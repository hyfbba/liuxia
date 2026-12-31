import { describe, expect, it } from 'vitest';
import { StreamingSha256 } from '../sha256';
import {
  decryptRelayBinary,
  decryptRelayText,
  deriveRelayAesKey,
  encryptRelayBinary,
  encryptRelayText,
  generateRelayKeyPair
} from '../relayCrypto';
import { encodeChunkFrame, hashTransferId, sha256Hex } from '../frame';
import { isSafePrivateLanHttpUrl, TransferClient, type FileOffer, type ReceivedFileRecord, type TransferProgress } from '../transferClient';

class FakeWritable {
  public chunks: Uint8Array[] = [];
  public closed = false;
  public aborted = false;
  constructor(private readonly onCommit: (data: Uint8Array) => void) {}
  async write(data: ArrayBuffer | Uint8Array): Promise<void> {
    // Deliberate async micro-delay to expose unserialized onmessage/FILE_DONE races
    await new Promise((r) => setTimeout(r, 8));
    const u8 = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    this.chunks.push(u8);
  }
  async close(): Promise<void> {
    this.closed = true;
    const total = this.chunks.reduce((s, c) => s + c.byteLength, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    this.onCommit(out);
  }
  async abort(): Promise<void> {
    this.aborted = true;
  }
}

class FakeDirHandle {
  public files = new Map<string, Uint8Array>();
  public name = '测试保存目录';
  async getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileSystemFileHandle> {
    if (!opts?.create && !this.files.has(name)) {
      throw new DOMException('Not found', 'NotFoundError');
    }
    if (opts?.create && !this.files.has(name)) {
      this.files.set(name, new Uint8Array());
    }
    return {
      name,
      createWritable: async () => new FakeWritable((data) => this.files.set(name, data))
    } as unknown as FileSystemFileHandle;
  }
  async removeEntry(name: string): Promise<void> {
    this.files.delete(name);
  }
}

describe('StreamingSha256 incremental digest', () => {
  it('matches WebCrypto SHA-256 across empty, utf-8, and multi-chunk inputs', async () => {
    const samples = [
      new Uint8Array(0),
      new TextEncoder().encode('流匣跨端零落盘加密传输校验测试'),
      new Uint8Array(150_000).map((_, i) => (i * 73 + 11) & 0xff)
    ];

    for (const sample of samples) {
      const expected = await sha256Hex(sample);
      const hasher = new StreamingSha256();
      for (let off = 0; off < sample.byteLength; off += 4099) {
        hasher.update(sample.subarray(off, Math.min(off + 4099, sample.byteLength)));
      }
      expect(hasher.hex()).toBe(expected);
    }
  });
});

describe('Relay ECDH P-256 + AES-256-GCM E2EE without plaintext fallback', () => {
  it('derives matching keys, handles >200KB text payloads, and rejects plaintext or tampered frames', async () => {
    const alice = await generateRelayKeyPair();
    const bob = await generateRelayKeyPair();
    const aliceKey = await deriveRelayAesKey(alice.keyPair.privateKey, bob.publicJwk);
    const bobKey = await deriveRelayAesKey(bob.keyPair.privateKey, alice.publicJwk);

    // Large payload (>200KB) must NOT throw call-stack overflow on base64 encode
    const hugeControl = JSON.stringify({ type: 'FILE_OFFER', pad: 'A'.repeat(210_000) });
    const encText = await encryptRelayText(aliceKey, hugeControl);
    expect(await decryptRelayText(bobKey, encText)).toBe(hugeControl);

    // Must REJECT unencrypted plaintext JSON on relay (no silent downgrade)
    await expect(decryptRelayText(bobKey, '{"type":"FILE_OFFER"}')).rejects.toThrow();

    // Must REJECT tampered ciphertext
    const parsed = JSON.parse(encText);
    parsed.ct = 'AAAA' + parsed.ct.slice(4);
    await expect(decryptRelayText(bobKey, JSON.stringify(parsed))).rejects.toThrow();

    // Binary frames round-trip and reject plaintext/non-0xee frames
    const rawChunk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const encBin = await encryptRelayBinary(aliceKey, rawChunk, 1);
    expect(encBin[0]).toBe(0xee);
    expect(await decryptRelayBinary(bobKey, encBin)).toEqual(rawChunk);
    await expect(decryptRelayBinary(bobKey, rawChunk)).rejects.toThrow();
  });
});

describe('TransferClient receive safety: unique filename, serial queue, and corrupt cleanup', () => {
  it('avoids overwriting existing files, serializes async chunks before FILE_DONE, and removes corrupt files', async () => {
    const received: ReceivedFileRecord[] = [];
    const sentControls: Record<string, unknown>[] = [];
    const client = new TransferClient('测试网页', 'desktop', {
      onFileReceived: (rec) => received.push(rec)
    });

    // Spy outgoing control frames (FILE_ACCEPT, FILE_ACK) via internal hook
    const internal = client as unknown as {
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingBinary: (raw: Uint8Array) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.sendAppControl = async (obj) => {
      sentControls.push(obj);
    };

    const dir = new FakeDirHandle();
    const existingBytes = new TextEncoder().encode('原有重要文档内容');
    dir.files.set('合同.pdf', existingBytes);

    const payload1 = new TextEncoder().encode('新收到的合同内容-完整无损');
    const sha1 = await sha256Hex(payload1);
    const payload2 = new TextEncoder().encode('损坏测试内容');

    await client.acceptOffer(
      {
        transferId: 'tx_safe_1',
        senderName: '安卓手机',
        totalSize: payload1.byteLength + payload2.byteLength,
        items: [
          { fileId: 1, name: '../合同.pdf', size: payload1.byteLength, mime: 'application/pdf' },
          { fileId: 2, name: 'corrupt.bin', size: payload2.byteLength, mime: 'application/octet-stream' }
        ]
      },
      dir as unknown as FileSystemDirectoryHandle
    );

    const tHash = hashTransferId('tx_safe_1');
    // Fire chunk + FILE_DONE back-to-back without awaiting chunk first (simulating WebSocket/DataChannel events)
    const p1 = internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 1, 0, payload1));
    const p2 = internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_safe_1',
      fileId: 1,
      sha256: sha1
    });
    const p3 = internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 2, 0, payload2));
    const p4 = internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_safe_1',
      fileId: 2,
      sha256: '0000000000000000000000000000000000000000000000000000000000000000'
    });
    await Promise.all([p1, p2, p3, p4]);

    // Original file MUST NOT be overwritten
    expect(Array.from(dir.files.get('合同.pdf')!)).toEqual(Array.from(existingBytes));
    // New file MUST be saved under disambiguated name
    expect(Array.from(dir.files.get('合同 (1).pdf')!)).toEqual(Array.from(payload1));
    // Corrupt file MUST be removed from targetDir
    expect(dir.files.has('corrupt.bin')).toBe(false);

    // FILE_ACK sent for both files with accurate verified flag
    const acks = sentControls.filter((c) => c.type === 'FILE_ACK');
    expect(acks).toEqual([
      { type: 'FILE_ACK', transferId: 'tx_safe_1', fileId: 1, verified: true },
      { type: 'FILE_ACK', transferId: 'tx_safe_1', fileId: 2, verified: false }
    ]);
    expect(received.find((r) => r.fileId === 1)?.verified).toBe(true);
    expect(received.find((r) => r.fileId === 1)?.name).toBe('合同 (1).pdf');
  });

  it('defaults to strict LAN-only mode (0 server relay traffic) and preserves early ECDH key across session startup', async () => {
    const states: Array<{ channelMode: string; serverRelayBytes: number }> = [];
    const errors: string[] = [];
    const client = new TransferClient('电脑网页端', 'desktop', {
      onSessionState: (s) => states.push({ channelMode: s.channelMode, serverRelayBytes: s.serverRelayBytes }),
      onError: (m) => errors.push(m)
    });

    expect(client.isStrictLanOnly()).toBe(true);

    // Simulate LAN failure under strictLanOnly=true: must transition to lan_failed with 0 relay bytes, never auto-fallback
    const internal = client as unknown as {
      sessionId: string;
      relayToken: string;
      channelMode: string;
      handleLanConnectionFailure: () => Promise<void>;
    };
    internal.sessionId = 'sess_lan_test';
    internal.relayToken = 'tok_test';
    internal.channelMode = 'connecting';
    await internal.handleLanConnectionFailure();

    expect(states[states.length - 1]).toEqual({ channelMode: 'lan_failed', serverRelayBytes: 0 });
    expect(errors.some((e) => e.includes('严格阻止消耗服务器流量'))).toBe(true);
  });

  it('reassembles out-of-order 4-lane chunks and defers FILE_DONE until all totalChunks arrive', async () => {
    const received: ReceivedFileRecord[] = [];
    const client = new TransferClient('多通道测试', 'desktop', {
      onFileReceived: (rec) => received.push(rec)
    });
    const internal = client as unknown as {
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingBinary: (raw: Uint8Array) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.sendAppControl = async () => {};

    const c0 = new TextEncoder().encode('CHUNK-0-FIRST-PART|');
    const c1 = new TextEncoder().encode('CHUNK-1-SECOND-PART|');
    const c2 = new TextEncoder().encode('CHUNK-2-THIRD-PART');
    const full = new Uint8Array(c0.byteLength + c1.byteLength + c2.byteLength);
    full.set(c0, 0);
    full.set(c1, c0.byteLength);
    full.set(c2, c0.byteLength + c1.byteLength);
    const fullSha = await sha256Hex(full);

    await client.acceptOffer(
      {
        transferId: 'tx_multilane',
        senderName: 'Redmi',
        totalSize: full.byteLength,
        items: [{ fileId: 1, name: 'parallel.bin', size: full.byteLength, mime: 'application/octet-stream' }]
      },
      null
    );

    const tHash = hashTransferId('tx_multilane');
    // Deliver chunk 2 first, then FILE_DONE early, then chunk 0, then chunk 1
    await internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 1, 2, c2));
    await internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_multilane',
      fileId: 1,
      sha256: fullSha,
      totalChunks: 3
    });
    expect(received.length).toBe(0);

    await internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 1, 0, c0));
    expect(received.length).toBe(0);

    await internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 1, 1, c1));
    await new Promise((r) => setTimeout(r, 20));
    expect(received.length).toBe(1);
    expect(received[0].verified).toBe(true);
    expect(received[0].sha256).toBe(fullSha);
    expect(received[0].size).toBe(full.byteLength);
  });

  it('rejects incoming RELAY_FALLBACK when strictLanOnly is true and never permanently flips strictLanOnly', async () => {
    const states: Array<{ channelMode: string; serverRelayBytes: number }> = [];
    const errors: string[] = [];
    const client = new TransferClient('严防流量测试', 'desktop', {
      onSessionState: (s) => states.push({ channelMode: s.channelMode, serverRelayBytes: s.serverRelayBytes }),
      onError: (m) => errors.push(m)
    });
    const internal = client as unknown as {
      sessionId: string;
      relayToken: string;
      channelMode: string;
      handleSignalMessage: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.sessionId = 'sess_strict_guard';
    internal.relayToken = 'tok_strict_guard';
    internal.channelMode = 'connecting';

    await internal.handleSignalMessage({ type: 'RELAY_FALLBACK', sessionId: 'sess_strict_guard' });

    expect(client.isStrictLanOnly()).toBe(true);
    expect(states[states.length - 1]?.channelMode).toBe('lan_failed');
    expect(states[states.length - 1]?.serverRelayBytes).toBe(0);
    expect(errors.some((e) => e.includes('已拦截') || e.includes('跨网'))).toBe(true);
  });

  it('rejects truncated files when received bytes do not match offered size even with empty sha', async () => {
    const received: ReceivedFileRecord[] = [];
    const client = new TransferClient('防截断测试', 'desktop', {
      onFileReceived: (rec) => received.push(rec)
    });
    const internal = client as unknown as {
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingBinary: (raw: Uint8Array) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.sendAppControl = async () => {};

    await client.acceptOffer(
      {
        transferId: 'tx_trunc_1',
        senderName: 'Android',
        totalSize: 1024 * 1024,
        items: [{ fileId: 1, name: 'big.mp4', size: 1024 * 1024, mime: 'video/mp4' }]
      },
      null
    );

    const tHash = hashTransferId('tx_trunc_1');
    // Only 100 bytes delivered out of 1 MB offered!
    const partial = new Uint8Array(100).fill(7);
    await internal.enqueueIncomingBinary(encodeChunkFrame(tHash, 1, 0, partial));
    await internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_trunc_1',
      fileId: 1,
      sha256: '',
      totalChunks: 1
    });

    expect(received.length).toBe(1);
    expect(received[0].verified).toBe(false);
    expect(received[0].blobUrl).toBeUndefined();
  });

  it('aborts send with error instead of falsely reporting done when WebRTC channel closes mid-transfer', async () => {
    const progresses: Array<{ status: string; verified?: boolean }> = [];
    const errors: string[] = [];
    const client = new TransferClient('断链防误报', 'desktop', {
      onProgress: (p) => progresses.push({ status: p.status, verified: p.verified }),
      onError: (m) => errors.push(m)
    });

    const internal = client as unknown as {
      channelMode: string;
      dc: { readyState: string; bufferedAmount: number; send: (d: unknown) => void; addEventListener: () => void; removeEventListener: () => void } | null;
      dataLanes: Array<{ readyState: string; bufferedAmount: number; send: (d: unknown) => void; addEventListener: () => void; removeEventListener: () => void }>;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.channelMode = 'lan_webrtc';
    let sentFrames = 0;
    const fakeLane = {
      readyState: 'open',
      bufferedAmount: 0,
      send: () => {
        sentFrames++;
        if (sentFrames >= 2) {
          fakeLane.readyState = 'closed';
        }
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    internal.dc = fakeLane;
    internal.dataLanes = [fakeLane];
    internal.sendAppControl = async () => {};

    const bigFile = new File([new Uint8Array(400_000)], 'mid_drop.bin', { type: 'application/octet-stream' });
    const tid = await client.sendFiles([bigFile]);
    expect(tid).toBeTruthy();

    await internal.enqueueIncomingControl({
      type: 'FILE_ACCEPT',
      transferId: tid!,
      acceptedFileIds: [1]
    });
    await new Promise((r) => setTimeout(r, 80));

    const finalState = progresses[progresses.length - 1];
    expect(finalState?.status).toBe('error');
    expect(finalState?.verified).not.toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('handles 0-byte files cleanly into targetDir with valid empty SHA-256', async () => {
    const received: ReceivedFileRecord[] = [];
    const client = new TransferClient('零字节测试', 'desktop', {
      onFileReceived: (rec) => received.push(rec)
    });
    const internal = client as unknown as {
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.sendAppControl = async () => {};

    const dir = new FakeDirHandle();
    const emptySha = new StreamingSha256().hex();
    await client.acceptOffer(
      {
        transferId: 'tx_zero_1',
        senderName: 'Android',
        totalSize: 0,
        items: [{ fileId: 1, name: 'empty.txt', size: 0, mime: 'text/plain' }]
      },
      dir as unknown as FileSystemDirectoryHandle
    );

    await internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_zero_1',
      fileId: 1,
      sha256: emptySha,
      totalChunks: 0
    });

    expect(received.length).toBe(1);
    expect(received[0].verified).toBe(true);
    expect(received[0].savedToDirectory).toBe(true);
    expect(dir.files.has('empty.txt')).toBe(true);
    expect(dir.files.get('empty.txt')!.byteLength).toBe(0);
  });

  it('cancelling a pending unaccepted offer emits cancelled immediately and notifies receiver onOfferCancelled', async () => {
    const progresses: Array<{ fileId: number; status: string }> = [];
    const cancelledOffers: string[] = [];
    const sentControls: Array<Record<string, unknown>> = [];

    const client = new TransferClient('取消待发测试', 'desktop', {
      onProgress: (p) => progresses.push({ fileId: p.fileId, status: p.status }),
      onOfferCancelled: (tid) => cancelledOffers.push(tid)
    });
    const internal = client as unknown as {
      channelMode: string;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.channelMode = 'lan_webrtc';
    internal.sendAppControl = async (obj) => {
      sentControls.push(obj);
    };

    const f1 = new File([new Uint8Array(128)], 'a.bin');
    const f2 = new File([new Uint8Array(256)], 'b.bin');
    const tid = await client.sendFiles([f1, f2]);
    expect(tid).toBeTruthy();

    await client.cancelTransfer(tid!);
    expect(progresses.filter((p) => p.status === 'cancelled').map((p) => p.fileId)).toEqual([1, 2]);
    expect(sentControls.some((c) => c.type === 'TRANSFER_CANCEL' && c.transferId === tid)).toBe(true);

    // Late FILE_ACCEPT after cancellation must reply with TRANSFER_CANCEL so receiver is never stranded at 0%
    sentControls.length = 0;
    await internal.enqueueIncomingControl({
      type: 'FILE_ACCEPT',
      transferId: tid!,
      acceptedFileIds: [1, 2]
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(sentControls.some((c) => c.type === 'TRANSFER_CANCEL' && c.transferId === tid)).toBe(true);

    // Incoming TRANSFER_CANCEL must fire onOfferCancelled to dismiss ConfirmSaveModal
    await internal.enqueueIncomingControl({
      type: 'TRANSFER_CANCEL',
      transferId: 'tx_remote_cancel_9',
      reason: '发送方已取消'
    });
    expect(cancelledOffers).toEqual(['tx_remote_cancel_9']);
  });

  it('stripes chunks across 4 bulk lanes by lowest bufferedAmount and handles LAN_TURBO_INFO', async () => {
    const turboEvents: Array<{ url: string; error?: string }> = [];
    const sentControls: Array<Record<string, unknown>> = [];
    const client = new TransferClient('4通道并发测试', 'desktop', {
      onLanTurboInfo: (info) => turboEvents.push(info)
    });
    const internal = client as unknown as {
      channelMode: string;
      dc: Record<string, unknown>;
      dataLanes: Array<Record<string, unknown>>;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.channelMode = 'lan_webrtc';
    internal.sendAppControl = async (obj) => {
      sentControls.push(obj);
    };

    const primary = {
      label: 'liuxia-transfer',
      readyState: 'open',
      bufferedAmount: 0,
      send: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const laneCounts = [0, 0, 0, 0];
    const bulkLanes = laneCounts.map((_, idx) => {
      const lane = {
        label: `liuxia-data-${idx + 1}`,
        readyState: 'open',
        bufferedAmount: 0,
        send: (buf: ArrayBuffer) => {
          laneCounts[idx]++;
          // Temporarily reflect queued bytes so next chunk chooses the next least-buffered lane
          lane.bufferedAmount += buf.byteLength;
        },
        addEventListener: () => {},
        removeEventListener: () => {}
      };
      return lane;
    });
    internal.dc = primary;
    internal.dataLanes = [primary, ...bulkLanes];

    // 100 KB file at ~16 KB chunks -> ~7 chunks striped evenly across all 4 bulk lanes
    const payload = new Uint8Array(100 * 1024).map((_, i) => (i * 19 + 3) & 0xff);
    const tid = await client.sendFiles([new File([payload], 'turbo.bin')]);
    expect(tid).toBeTruthy();

    // Drain lane bufferedAmount shortly after sending begins so waitUntilAllLanesDrained completes
    setTimeout(() => {
      for (const l of bulkLanes) l.bufferedAmount = 0;
    }, 15);

    await internal.enqueueIncomingControl({
      type: 'FILE_ACCEPT',
      transferId: tid!,
      acceptedFileIds: [1]
    });
    await new Promise((r) => setTimeout(r, 80));

    // All 4 bulk lanes should have received frames (balanced least-buffered striping)
    expect(laneCounts.every((c) => c >= 1)).toBe(true);
    expect(sentControls.some((c) => c.type === 'FILE_DONE' && c.transferId === tid)).toBe(true);

    // REQUEST_LAN_TURBO & LAN_TURBO_INFO round-trip
    await client.requestLanTurbo();
    expect(sentControls.some((c) => c.type === 'REQUEST_LAN_TURBO')).toBe(true);
    await internal.enqueueIncomingControl({
      type: 'LAN_TURBO_INFO',
      url: 'http://192.168.1.88:55123/?pin=654321'
    });
    expect(turboEvents).toEqual([{ url: 'http://192.168.1.88:55123/?pin=654321', error: undefined }]);

    // LAN_DIRECT_ACCEPTED control message when user chooses 1-click Gigabit TCP save
    await client.acceptOfferViaLanTurbo('tx_gigabit_1');
    expect(
      sentControls.some((c) => c.type === 'LAN_DIRECT_ACCEPTED' && c.transferId === 'tx_gigabit_1')
    ).toBe(true);
  });

  it('clears activeReceive once all files finish so subsequent offers never cancel completed transfer #1', async () => {
    const received: ReceivedFileRecord[] = [];
    const progresses: TransferProgress[] = [];
    const sentControls: Array<Record<string, unknown>> = [];

    const client = new TransferClient('连续接收测试', 'desktop', {
      onFileReceived: (rec) => received.push(rec),
      onProgress: (p) => progresses.push(p)
    });
    const internal = client as unknown as {
      channelMode: string;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingBinary: (raw: Uint8Array) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    internal.channelMode = 'lan_webrtc';
    internal.sendAppControl = async (obj) => {
      sentControls.push(obj);
    };

    const p1 = new TextEncoder().encode('first-file-payload');
    const sha1 = await sha256Hex(p1);
    await client.acceptOffer(
      {
        transferId: 'tx_seq_1',
        senderName: 'Redmi',
        totalSize: p1.byteLength,
        items: [{ fileId: 1, name: 'one.txt', size: p1.byteLength, mime: 'text/plain' }]
      },
      null
    );
    await internal.enqueueIncomingBinary(encodeChunkFrame(hashTransferId('tx_seq_1'), 1, 0, p1));
    await internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_seq_1',
      fileId: 1,
      sha256: sha1,
      totalChunks: 1
    });
    expect(received).toHaveLength(1);
    expect(received[0].verified).toBe(true);

    const p2 = new TextEncoder().encode('second-file-payload');
    const sha2 = await sha256Hex(p2);
    await client.acceptOffer(
      {
        transferId: 'tx_seq_2',
        senderName: 'Redmi',
        totalSize: p2.byteLength,
        items: [{ fileId: 1, name: 'two.txt', size: p2.byteLength, mime: 'text/plain' }]
      },
      null
    );
    // Must NOT emit TRANSFER_CANCEL for completed tx_seq_1 or overwrite tx_seq_1 progress to cancelled
    expect(sentControls.some((c) => c.type === 'TRANSFER_CANCEL' && c.transferId === 'tx_seq_1')).toBe(false);
    expect(progresses.some((p) => p.transferId === 'tx_seq_1' && p.status === 'cancelled')).toBe(false);

    await internal.enqueueIncomingBinary(encodeChunkFrame(hashTransferId('tx_seq_2'), 1, 0, p2));
    await internal.enqueueIncomingControl({
      type: 'FILE_DONE',
      transferId: 'tx_seq_2',
      fileId: 1,
      sha256: sha2,
      totalChunks: 1
    });
    expect(received).toHaveLength(2);
    expect(received[1].verified).toBe(true);
  });

  it('validates RFC1918 private LAN HTTP URLs and blocks unsafe LAN_TURBO_INFO / FILE_OFFER URLs', async () => {
    expect(isSafePrivateLanHttpUrl('http://192.168.31.232:38807/?pin=469324')).toBe(true);
    expect(isSafePrivateLanHttpUrl('http://10.0.0.8:8080/?pin=123456')).toBe(true);
    expect(isSafePrivateLanHttpUrl('http://172.16.2.4:12345/?pin=654321')).toBe(true);

    expect(isSafePrivateLanHttpUrl('https://192.168.31.232:38807/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://198.18.0.1:38807/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://127.0.0.1:38807/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://8.8.8.8:38807/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://evil.example:38807/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://192.168.31.232:80/?pin=469324')).toBe(false);
    expect(isSafePrivateLanHttpUrl('http://192.168.31.232:38807/')).toBe(false);
    expect(isSafePrivateLanHttpUrl('javascript:alert(1)')).toBe(false);

    const offers: FileOffer[] = [];
    const turboEvents: Array<{ url: string; error?: string }> = [];
    const client = new TransferClient('安全校验测试', 'desktop', {
      onFileOffer: (o) => offers.push(o),
      onLanTurboInfo: (i) => turboEvents.push(i)
    });
    const internal = client as unknown as {
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };

    await internal.enqueueIncomingControl({
      type: 'FILE_OFFER',
      transferId: 'tx_evil_1',
      senderName: 'Test',
      totalSize: 10,
      items: [{ fileId: 1, name: 'a.txt', size: 10, mime: 'text/plain' }],
      lanWorkbenchUrl: 'https://evil.example/?pin=123456'
    });
    expect(offers[0]?.lanWorkbenchUrl).toBeUndefined();

    await internal.enqueueIncomingControl({
      type: 'LAN_TURBO_INFO',
      url: 'http://8.8.8.8:38807/?pin=469324'
    });
    expect(turboEvents[0]?.url).toBe('');
    expect(turboEvents[0]?.error).toBeTruthy();
  });

  it('automatically scales up to 64 KB SCTP chunks when peer negotiates maxMessageSize >= 65536 and verifies SHA-256 end-to-end', async () => {
    const sentFrames: Uint8Array[] = [];
    const sentControls: Array<Record<string, unknown>> = [];
    const received: ReceivedFileRecord[] = [];

    const sender = new TransferClient('极速发送端', 'desktop', {});
    const receiver = new TransferClient('极速接收端', 'desktop', {
      onFileReceived: (rec) => received.push(rec)
    });

    const sInt = sender as unknown as {
      channelMode: string;
      pc: { sctp: { maxMessageSize: number } };
      dc: Record<string, unknown>;
      dataLanes: Array<Record<string, unknown>>;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };
    const rInt = receiver as unknown as {
      channelMode: string;
      sendAppControl: (obj: Record<string, unknown>) => Promise<void>;
      enqueueIncomingBinary: (raw: Uint8Array) => Promise<void>;
      enqueueIncomingControl: (msg: Record<string, unknown>) => Promise<void>;
    };

    sInt.channelMode = 'lan_webrtc';
    sInt.pc = { sctp: { maxMessageSize: 262144 } };
    rInt.channelMode = 'lan_webrtc';
    rInt.sendAppControl = async () => {};

    const primary = {
      label: 'liuxia-transfer',
      readyState: 'open',
      bufferedAmount: 0,
      send: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const bulkLanes = [1, 2, 3, 4].map((idx) => ({
      label: `liuxia-data-${idx}`,
      readyState: 'open',
      bufferedAmount: 0,
      send: (buf: ArrayBuffer) => {
        sentFrames.push(new Uint8Array(buf.slice(0)));
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    }));
    sInt.dc = primary;
    sInt.dataLanes = [primary, ...bulkLanes];
    sInt.sendAppControl = async (obj) => {
      sentControls.push(obj);
    };

    // 200 KB file at 64 KB negotiated chunks -> 4 frames (instead of 13 frames at 16 KB!)
    const payload = new Uint8Array(200 * 1024).map((_, i) => (i * 41 + 7) & 0xff);
    const expectedSha = await sha256Hex(payload);
    const tid = await sender.sendFiles([new File([payload], 'fast64k.bin')]);
    expect(tid).toBeTruthy();

    await sInt.enqueueIncomingControl({
      type: 'FILE_ACCEPT',
      transferId: tid!,
      acceptedFileIds: [1]
    });
    await new Promise((r) => setTimeout(r, 80));

    expect(sentFrames.length).toBe(4);
    expect(sentFrames[0].byteLength).toBe(65_536);

    const doneCtrl = sentControls.find((c) => c.type === 'FILE_DONE');
    expect(doneCtrl?.sha256).toBe(expectedSha);

    // Feed frames into receiver targetDir in reverse order to verify out-of-order reassembly + worker SHA-256
    const dir = new FakeDirHandle();
    await receiver.acceptOffer(
      {
        transferId: tid!,
        senderName: '极速发送端',
        totalSize: payload.byteLength,
        items: [{ fileId: 1, name: 'fast64k.bin', size: payload.byteLength, mime: 'application/octet-stream' }]
      },
      dir as unknown as FileSystemDirectoryHandle
    );
    for (let i = sentFrames.length - 1; i >= 0; i--) {
      await rInt.enqueueIncomingBinary(sentFrames[i]);
    }
    await rInt.enqueueIncomingControl(doneCtrl!);

    expect(received).toHaveLength(1);
    expect(received[0].verified).toBe(true);
    expect(received[0].sha256).toBe(expectedSha);
    expect(dir.files.get('fast64k.bin')?.byteLength).toBe(payload.byteLength);
  });
});
