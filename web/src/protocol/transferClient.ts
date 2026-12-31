import {
  DEFAULT_CHUNK_SIZE,
  LAN_FAST_CHUNK_SIZE,
  RELAY_FAST_CHUNK_SIZE,
  decodeChunkFrame,
  encodeChunkFrame,
  hashTransferId,
  readBlobArrayBuffer,
  sha256Hex,
  toArrayBuffer
} from './frame';
import { resolveUniqueFileName, sanitizeFileName } from './filename';
import {
  decryptRelayBinary,
  decryptRelayText,
  deriveRelayAesKey,
  encryptRelayBinary,
  encryptRelayText,
  generateRelayKeyPair
} from './relayCrypto';
import { StreamingSha256 } from './sha256';
import { AsyncStreamingSha256 } from './sha256Worker';
import { getOrCreateVisitorId } from './telemetryBeacon';

export type ChannelMode = 'idle' | 'connecting' | 'lan_webrtc' | 'lan_failed' | 'relay_encrypted';

export interface DiscoveredPeer {
  peerId: string;
  name: string;
  deviceType: 'android' | 'desktop' | 'mobile';
  clientKey?: string;
}

export interface IncomingPairRequest {
  fromPeerId: string;
  fromName: string;
  fromDeviceType: string;
  fromClientKey?: string;
}

export interface FileOfferItem {
  fileId: number;
  name: string;
  size: number;
  mime: string;
  category?: string;
}

export interface FileOffer {
  transferId: string;
  senderName: string;
  items: FileOfferItem[];
  totalSize: number;
  lanWorkbenchUrl?: string;
}

export interface TransferProgress {
  transferId: string;
  fileId: number;
  fileName: string;
  direction: 'send' | 'receive';
  transferredBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  status: 'pending' | 'active' | 'done' | 'cancelled' | 'error';
  sha256?: string;
  verified?: boolean;
  error?: string;
}

export interface ReceivedFileRecord {
  id: string;
  transferId: string;
  fileId: number;
  name: string;
  size: number;
  mime: string;
  sha256: string;
  verified: boolean;
  savedToDirectory: boolean;
  blobUrl?: string;
  receivedAt: number;
}

export interface ChatTextMessage {
  id: string;
  sender: 'self' | 'peer';
  text: string;
  timestamp: number;
}

export interface TransferClientCallbacks {
  onWelcome?: (info: { peerId: string; pairCode: string; pairExpiresAt: number }) => void;
  onPeers?: (peers: DiscoveredPeer[]) => void;
  onPairRequest?: (req: IncomingPairRequest) => void;
  onSessionState?: (state: {
    connected: boolean;
    peerName: string;
    remoteDeviceType?: string;
    remoteClientKey?: string;
    channelMode: ChannelMode;
    sessionId: string;
    serverRelayBytes: number;
    icePathSummary?: string;
  }) => void;
  onFileOffer?: (offer: FileOffer) => void;
  onOfferCancelled?: (transferId: string) => void;
  onProgress?: (progress: TransferProgress) => void;
  onFileReceived?: (record: ReceivedFileRecord) => void;
  onTextMessage?: (msg: ChatTextMessage) => void;
  onLanTurboInfo?: (info: { url: string; error?: string }) => void;
  onError?: (message: string) => void;
}

interface SpeedWindow {
  samples: Array<{ t: number; b: number }>;
}

function recordSpeedSample(win: SpeedWindow, now: number, totalBytes: number, startTime: number): number {
  win.samples.push({ t: now, b: totalBytes });
  const cutoff = now - 1200;
  while (win.samples.length > 2 && win.samples[0].t < cutoff) {
    win.samples.shift();
  }
  const oldest = win.samples[0];
  const dtSec = (now - oldest.t) / 1000;
  if (dtSec >= 0.25 && totalBytes >= oldest.b) {
    return Math.round((totalBytes - oldest.b) / dtSec);
  }
  return Math.round(totalBytes / Math.max(0.05, (now - startTime) / 1000));
}

async function yieldToMain(): Promise<void> {
  const g = globalThis as unknown as { scheduler?: { yield?: () => Promise<void> } };
  if (g.scheduler && typeof g.scheduler.yield === 'function') {
    await g.scheduler.yield();
    return;
  }
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

interface PendingReceiveState {
  transferId: string;
  transferHash: number;
  items: Map<number, FileOfferItem>;
  writers: Map<number, FileSystemWritableFileStream | null>;
  writeBuffers: Map<number, { parts: Uint8Array[]; bytes: number }>;
  blobAccumulators: Map<number, { parts: Uint8Array[]; bytes: number }>;
  finalNames: Map<number, string>;
  hashers: Map<number, AsyncStreamingSha256 | null>;
  chunks: Map<number, Uint8Array[]>;
  pendingChunks: Map<number, Map<number, Uint8Array>>;
  nextChunkIndex: Map<number, number>;
  deferredDone: Map<number, { expectedSha: string; totalChunks: number }>;
  receivedBytes: Map<number, number>;
  startedAt: Map<number, number>;
  speedWindows: Map<number, SpeedWindow>;
  lastUiUpdateAt: Map<number, number>;
  targetDir: FileSystemDirectoryHandle | null;
  usedNames: Set<string>;
}

const ICE_TIMEOUT_MS = 15_000;
// 4 parallel reliable-unordered bulk SCTP DataChannels (zero Head-of-Line blocking) with
// 2.5 MB/lane & 10 MB aggregate cap safely below Chromium's 16 MB SCTP buffer limit.
const EXTRA_DATA_LANE_COUNT = 4;
const LANE_HIGH_WATER_BYTES = Math.floor(2.5 * 1024 * 1024);
const LANE_LOW_WATER_BYTES = Math.floor(1.25 * 1024 * 1024);
const AGGREGATE_HIGH_WATER_BYTES = 10 * 1024 * 1024;
const AGGREGATE_LOW_WATER_BYTES = 5 * 1024 * 1024;
const RELAY_HIGH_WATER_BYTES = 4 * 1024 * 1024;
const RELAY_ENCRYPT_PIPELINE_BATCH = 4;
const SEND_STALL_TIMEOUT_MS = 30_000;
const DISK_READ_BATCH_BYTES = 8 * 1024 * 1024;
const DISK_WRITE_BATCH_BYTES = 8 * 1024 * 1024;
const BLOB_COMPACT_BATCH_BYTES = 8 * 1024 * 1024;
const HARDWARE_HASH_MAX_BYTES = 256 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 100;
const SIGNAL_HEARTBEAT_MS = 14_000;

const DOMESTIC_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478', 'stun:stun.chat.bilibili.com:3478'] }
];

function getOrCreateStableClientId(): string {
  // Per-tab sessionStorage avoids two open tabs evicting each other in a 2.5s reconnect loop
  const key = 'liuxia_web_tab_client_id';
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing && existing.length >= 8) return existing;
    const fresh =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 24)
        : `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function isVirtualProxyIceCandidate(candidateStr: string | undefined): boolean {
  if (!candidateStr) return false;
  // Filter out Clash/Mihomo fake-IP TUN addresses (198.18.0.0/15) so LAN WebRTC uses real physical Wi-Fi/Ethernet
  return /\b198\.(18|19)\.\d{1,3}\.\d{1,3}\b/.test(candidateStr);
}

export function isSafePrivateLanHttpUrl(raw: string): boolean {
  if (!raw || raw.length > 512) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:') return false;
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
    const pin = (u.searchParams.get('pin') || '').trim();
    if (pin.length < 4) return false;
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(u.hostname);
    if (!m) return false;
    const octets = m.slice(1).map((n) => Number(n));
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = octets;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  } catch {
    return false;
  }
}

export class TransferClient {
  private ws: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private dataLanes: RTCDataChannel[] = [];
  private iceTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private manualDisconnect = false;
  private lastBaseOrigin = '';

  private peerId = '';
  private clientId = getOrCreateStableClientId();
  private lastPeersById = new Map<string, DiscoveredPeer>();
  private deviceName: string;
  private deviceType: 'desktop' | 'mobile';
  private sessionId = '';
  private relayToken = '';
  private remotePeerId = '';
  private remotePeerName = '';
  private remoteDeviceType = '';
  private channelMode: ChannelMode = 'idle';
  private strictLanOnly = true;
  private serverRelayBytes = 0;
  private lastRelayUiEmitAt = 0;
  private icePathSummary = '';

  private pendingRemoteOffer: { sessionId: string; offer: RTCSessionDescriptionInit } | null = null;
  private pendingRemoteIce: Array<{ sessionId: string; candidate: RTCIceCandidateInit }> = [];
  private remoteDescReady = false;

  private ecdhKeyPair: CryptoKeyPair | null = null;
  private pendingRemoteJwk: { sessionId: string; jwk: JsonWebKey } | null = null;
  private relayAesKey: CryptoKey | null = null;
  private relayOpen = false;
  private relayEncCounter = 1;
  private rxQueue: Promise<void> = Promise.resolve();
  private txQueue: Promise<void> = Promise.resolve();

  private pendingSendOffers = new Map<
    string,
    { files: Map<number, File>; cancelled: boolean; started: boolean }
  >();
  private awaitingAck = new Map<string, { fileName: string; totalBytes: number; sha256: string }>();
  private activeReceive: PendingReceiveState | null = null;

  constructor(
    deviceName: string,
    deviceType: 'desktop' | 'mobile',
    private callbacks: TransferClientCallbacks
  ) {
    this.deviceName = deviceName;
    this.deviceType = deviceType;
  }

  setStrictLanOnly(enabled: boolean): void {
    this.strictLanOnly = enabled;
  }

  isStrictLanOnly(): boolean {
    return this.strictLanOnly;
  }

  async allowRelayForCurrentSession(): Promise<void> {
    if (!this.sessionId || !this.relayToken) {
      this.callbacks.onError?.('当前没有可切换的配对会话，请先重新配对');
      return;
    }
    // Scoped to THIS session only: do NOT permanently disable strictLanOnly for future sessions
    await this.activateRelayFallback(true);
  }

  connect(baseOrigin = window.location.origin, options?: { preserveTransport?: boolean }): void {
    const preserveTransport =
      Boolean(options?.preserveTransport) &&
      (this.channelMode === 'lan_webrtc' || this.channelMode === 'relay_encrypted');

    this.manualDisconnect = false;
    this.lastBaseOrigin = baseOrigin;
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!preserveTransport) {
      if (this.iceTimer !== null) {
        window.clearTimeout(this.iceTimer);
        this.iceTimer = null;
      }
      this.teardownSessionTransport(true);
      if (this.channelMode !== 'idle' || this.sessionId !== '') {
        this.sessionId = '';
        this.relayToken = '';
        this.remotePeerId = '';
        this.remotePeerName = '';
        this.remoteDeviceType = '';
        this.serverRelayBytes = 0;
        this.icePathSummary = '';
        this.channelMode = 'idle';
        this.emitSessionState(false);
      }
    }
    this.ws?.close();
    this.ws = null;

    const wsOrigin = baseOrigin.replace(/^http/i, 'ws');
    const visitorId = getOrCreateVisitorId();
    const visitorPart = visitorId ? `&visitorId=${encodeURIComponent(visitorId)}` : '';
    const url = `${wsOrigin}/api/v1/ws/signal?name=${encodeURIComponent(
      this.deviceName
    )}&deviceType=${encodeURIComponent(this.deviceType)}&clientId=${encodeURIComponent(this.clientId)}${visitorPart}`;

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = window.setInterval(() => {
        this.sendSignal({ type: 'PING' });
      }, SIGNAL_HEARTBEAT_MS);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        void this.handleSignalMessage(msg);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onerror = () => {
      this.callbacks.onError?.('信令连接短暂波动，正在自动重连...');
    };
    ws.onclose = (ev) => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (ev.code === 4001) {
        this.callbacks.onError?.('该设备已在另一个标签页打开互传，当前页已暂停自动重连');
        return;
      }
      if (!this.manualDisconnect && this.lastBaseOrigin) {
        this.reconnectTimer = window.setTimeout(() => {
          if (!this.manualDisconnect && !this.ws) {
            this.connect(this.lastBaseOrigin, { preserveTransport: true });
          }
        }, 2500);
      }
    };
  }

  refreshPairCode(): void {
    this.sendSignal({ type: 'REFRESH_CODE' });
  }

  requestPairByPeer(targetPeerId: string): void {
    this.sendSignal({ type: 'PAIR_REQUEST', targetPeer: targetPeerId });
  }

  requestPairByCode(code: string): void {
    const clean = code.replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6) {
      this.callbacks.onError?.('请输入完整的 6 位配对码');
      return;
    }
    this.sendSignal({ type: 'PAIR_REQUEST', pairCode: clean });
  }

  acceptPair(fromPeerId: string): void {
    this.sendSignal({ type: 'PAIR_ACCEPT', targetPeer: fromPeerId });
  }

  rejectPair(fromPeerId: string): void {
    this.sendSignal({ type: 'PAIR_REJECT', targetPeer: fromPeerId });
  }

  async sendFiles(files: File[]): Promise<string | null> {
    if (!files.length || (this.channelMode !== 'lan_webrtc' && this.channelMode !== 'relay_encrypted')) {
      this.callbacks.onError?.('请先与对方设备完成局域网直连配对后再发送文件');
      return null;
    }
    const transferId = `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const fileMap = new Map<number, File>();
    const items: FileOfferItem[] = [];
    let totalSize = 0;

    files.forEach((f, idx) => {
      const fileId = idx + 1;
      fileMap.set(fileId, f);
      totalSize += f.size;
      items.push({
        fileId,
        name: sanitizeFileName(f.name),
        size: f.size,
        mime: f.type || 'application/octet-stream'
      });
      this.callbacks.onProgress?.({
        transferId,
        fileId,
        fileName: sanitizeFileName(f.name),
        direction: 'send',
        transferredBytes: 0,
        totalBytes: f.size,
        bytesPerSec: 0,
        status: 'pending'
      });
    });

    this.pendingSendOffers.set(transferId, { files: fileMap, cancelled: false, started: false });
    try {
      await this.sendAppControl({
        type: 'FILE_OFFER',
        transferId,
        senderName: this.deviceName,
        items,
        totalSize
      });
    } catch (err) {
      this.pendingSendOffers.delete(transferId);
      const errMsg = err instanceof Error ? err.message : '发送传输请求失败';
      for (const [fid, f] of fileMap.entries()) {
        this.callbacks.onProgress?.({
          transferId,
          fileId: fid,
          fileName: sanitizeFileName(f.name),
          direction: 'send',
          transferredBytes: 0,
          totalBytes: f.size,
          bytesPerSec: 0,
          status: 'error',
          error: errMsg
        });
      }
      this.callbacks.onError?.(errMsg);
      return null;
    }
    return transferId;
  }

  async acceptOffer(
    offer: FileOffer,
    targetDir: FileSystemDirectoryHandle | null = null
  ): Promise<void> {
    if (this.activeReceive) {
      await this.cancelTransfer(this.activeReceive.transferId);
    }
    const items = new Map<number, FileOfferItem>();
    for (const item of offer.items) {
      items.set(item.fileId, item);
      this.callbacks.onProgress?.({
        transferId: offer.transferId,
        fileId: item.fileId,
        fileName: sanitizeFileName(item.name),
        direction: 'receive',
        transferredBytes: 0,
        totalBytes: item.size,
        bytesPerSec: 0,
        status: 'active'
      });
    }

    this.activeReceive = {
      transferId: offer.transferId,
      transferHash: hashTransferId(offer.transferId),
      items,
      writers: new Map(),
      writeBuffers: new Map(),
      blobAccumulators: new Map(),
      finalNames: new Map(),
      hashers: new Map(),
      chunks: new Map(),
      pendingChunks: new Map(),
      nextChunkIndex: new Map(),
      deferredDone: new Map(),
      receivedBytes: new Map(),
      startedAt: new Map(),
      speedWindows: new Map(),
      lastUiUpdateAt: new Map(),
      targetDir,
      usedNames: new Set()
    };

    await this.sendAppControl({
      type: 'FILE_ACCEPT',
      transferId: offer.transferId,
      acceptedFileIds: offer.items.map((i) => i.fileId)
    });
  }

  private async abortActiveReceive(): Promise<void> {
    const rx = this.activeReceive;
    this.activeReceive = null;
    if (!rx) return;
    for (const hasher of rx.hashers.values()) {
      hasher?.abort();
    }
    rx.hashers.clear();
    for (const [fid, writer] of rx.writers.entries()) {
      if (writer) {
        try {
          await writer.abort();
        } catch {
          // ignore
        }
        const finalName = rx.finalNames.get(fid);
        if (rx.targetDir && finalName) {
          try {
            await rx.targetDir.removeEntry(finalName);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  async rejectOffer(transferId: string): Promise<void> {
    await this.sendAppControl({
      type: 'FILE_REJECT',
      transferId,
      reason: '接收方已取消保存'
    });
  }

  async acceptOfferViaLanTurbo(transferId: string): Promise<void> {
    await this.sendAppControl({
      type: 'LAN_DIRECT_ACCEPTED',
      transferId
    });
  }

  async cancelTransfer(transferId: string): Promise<void> {
    const sending = this.pendingSendOffers.get(transferId);
    if (sending) {
      sending.cancelled = true;
      if (!sending.started) {
        for (const [fid, f] of sending.files.entries()) {
          this.callbacks.onProgress?.({
            transferId,
            fileId: fid,
            fileName: sanitizeFileName(f.name),
            direction: 'send',
            transferredBytes: 0,
            totalBytes: f.size,
            bytesPerSec: 0,
            status: 'cancelled'
          });
        }
        this.pendingSendOffers.delete(transferId);
      }
    }
    if (this.activeReceive?.transferId === transferId) {
      const rx = this.activeReceive;
      for (const [fid, item] of rx.items.entries()) {
        this.callbacks.onProgress?.({
          transferId,
          fileId: fid,
          fileName: rx.finalNames.get(fid) || sanitizeFileName(item.name),
          direction: 'receive',
          transferredBytes: rx.receivedBytes.get(fid) || 0,
          totalBytes: item.size,
          bytesPerSec: 0,
          status: 'cancelled'
        });
      }
      await this.abortActiveReceive();
    }
    try {
      await this.sendAppControl({
        type: 'TRANSFER_CANCEL',
        transferId,
        reason: '用户主动取消传输'
      });
    } catch {
      // ignore if transport already closed
    }
  }

  async sendText(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const msg = {
      type: 'TEXT_MESSAGE',
      id: `txt_${Date.now()}`,
      text: trimmed,
      timestamp: Date.now()
    };
    await this.sendAppControl(msg);
    this.callbacks.onTextMessage?.({
      id: msg.id,
      sender: 'self',
      text: trimmed,
      timestamp: msg.timestamp
    });
  }

  async requestLanTurbo(): Promise<void> {
    await this.sendAppControl({ type: 'REQUEST_LAN_TURBO' });
  }

  disconnectSession(): void {
    this.teardownSessionTransport(true);
    this.sessionId = '';
    this.relayToken = '';
    this.remotePeerId = '';
    this.remotePeerName = '';
    this.remoteDeviceType = '';
    this.serverRelayBytes = 0;
    this.icePathSummary = '';
    this.channelMode = 'idle';
    this.emitSessionState(false);
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearTimers();
    this.disconnectSession();
    this.ws?.close();
    this.ws = null;
  }

  getPeerId(): string {
    return this.peerId;
  }

  private clearTimers(): void {
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private teardownSessionTransport(clearPendingQueues: boolean): void {
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }
    for (const lane of this.dataLanes) {
      try {
        lane.close();
      } catch {
        // ignore
      }
    }
    this.dataLanes = [];
    const oldDc = this.dc;
    const oldPc = this.pc;
    const oldRelay = this.relayWs;
    this.dc = null;
    this.pc = null;
    this.relayWs = null;
    oldDc?.close();
    oldPc?.close();
    oldRelay?.close();
    this.relayAesKey = null;
    this.ecdhKeyPair = null;
    this.relayOpen = false;
    this.remoteDescReady = false;
    this.rxQueue = Promise.resolve();
    this.txQueue = Promise.resolve();
    for (const offer of this.pendingSendOffers.values()) {
      offer.cancelled = true;
    }
    this.pendingSendOffers.clear();
    this.awaitingAck.clear();
    if (clearPendingQueues) {
      this.pendingRemoteOffer = null;
      this.pendingRemoteIce = [];
      this.pendingRemoteJwk = null;
    }
    if (this.activeReceive) {
      void this.abortActiveReceive();
    }
  }

  private failActiveTransfersOnDisconnect(reason: string): void {
    for (const [transferId, offer] of this.pendingSendOffers.entries()) {
      offer.cancelled = true;
      if (!offer.started) {
        for (const [fid, f] of offer.files.entries()) {
          this.callbacks.onProgress?.({
            transferId,
            fileId: fid,
            fileName: sanitizeFileName(f.name),
            direction: 'send',
            transferredBytes: 0,
            totalBytes: f.size,
            bytesPerSec: 0,
            status: 'error',
            error: reason
          });
        }
      }
    }
    this.pendingSendOffers.clear();
    this.awaitingAck.clear();
    if (this.activeReceive) {
      const rx = this.activeReceive;
      for (const [fid, item] of rx.items.entries()) {
        this.callbacks.onProgress?.({
          transferId: rx.transferId,
          fileId: fid,
          fileName: rx.finalNames.get(fid) || sanitizeFileName(item.name),
          direction: 'receive',
          transferredBytes: rx.receivedBytes.get(fid) || 0,
          totalBytes: item.size,
          bytesPerSec: 0,
          status: 'error',
          error: reason
        });
      }
      void this.abortActiveReceive();
    }
  }

  private emitSessionState(connected: boolean): void {
    const remoteKey = this.lastPeersById.get(this.remotePeerId)?.clientKey || undefined;
    this.callbacks.onSessionState?.({
      connected,
      peerName: this.remotePeerName,
      remoteDeviceType: this.remoteDeviceType || undefined,
      remoteClientKey: remoteKey,
      channelMode: this.channelMode,
      sessionId: this.sessionId,
      serverRelayBytes: this.serverRelayBytes,
      icePathSummary: this.icePathSummary || undefined
    });
  }

  private async inspectActiveIcePath(pc: RTCPeerConnection | null): Promise<void> {
    if (!pc || typeof pc.getStats !== 'function') return;
    try {
      const report = await pc.getStats();
      const locals = new Map<string, Record<string, unknown>>();
      const remotes = new Map<string, Record<string, unknown>>();
      const pairs = new Map<string, Record<string, unknown>>();
      let transportSelectedPairId = '';
      let fallbackPair: Record<string, unknown> | null = null;
      report.forEach((stat: Record<string, unknown>) => {
        if (stat.type === 'local-candidate') locals.set(String(stat.id), stat);
        else if (stat.type === 'remote-candidate') remotes.set(String(stat.id), stat);
        else if (stat.type === 'transport' && stat.selectedCandidatePairId) {
          transportSelectedPairId = String(stat.selectedCandidatePairId);
        } else if (stat.type === 'candidate-pair') {
          pairs.set(String(stat.id), stat);
          if (
            (stat.nominated === true || stat.state === 'succeeded') &&
            (!fallbackPair || stat.nominated === true)
          ) {
            fallbackPair = stat;
          }
        }
      });
      const selectedPair = (transportSelectedPairId ? pairs.get(transportSelectedPairId) : null) || fallbackPair;
      if (!selectedPair) return;
      const pair = selectedPair as Record<string, unknown>;
      const loc = locals.get(String(pair.localCandidateId || ''));
      const rem = remotes.get(String(pair.remoteCandidateId || ''));
      const lType = String(loc?.candidateType || '');
      const rType = String(rem?.candidateType || '');
      const rIp = String(rem?.address || rem?.ip || '');
      if (lType === 'srflx' || rType === 'srflx') {
        this.icePathSummary = '路由器回环通道（建议用千兆原生直连提速）';
      } else if (lType === 'host' && rType === 'host') {
        this.icePathSummary = rIp ? `物理局域网 ${rIp}` : '物理局域网直连';
      } else if (lType || rType) {
        this.icePathSummary = '点对点局域网通道';
      }
      if (this.channelMode === 'lan_webrtc') {
        this.emitSessionState(true);
      }
    } catch {
      // ignore unsupported stats environments
    }
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private async handleSignalMessage(msg: Record<string, unknown>): Promise<void> {
    const msgSessionId = String(msg.sessionId || '');
    switch (msg.type) {
      case 'WELCOME':
        this.peerId = String(msg.peerId || '');
        this.callbacks.onWelcome?.({
          peerId: this.peerId,
          pairCode: String(msg.pairCode || ''),
          pairExpiresAt: Number(msg.pairExpiresAt || 0)
        });
        break;
      case 'PAIR_CODE_UPDATED':
        this.callbacks.onWelcome?.({
          peerId: this.peerId,
          pairCode: String(msg.pairCode || ''),
          pairExpiresAt: Number(msg.pairExpiresAt || 0)
        });
        break;
      case 'PEERS': {
        const list = (msg.peers as DiscoveredPeer[]) || [];
        this.lastPeersById.clear();
        for (const p of list) {
          this.lastPeersById.set(p.peerId, p);
        }
        this.callbacks.onPeers?.(list);
        break;
      }
      case 'PAIR_REQUEST': {
        const fromId = String(msg.fromPeerId || '');
        const known = this.lastPeersById.get(fromId);
        this.callbacks.onPairRequest?.({
          fromPeerId: fromId,
          fromName: String(msg.fromName || '未知设备'),
          fromDeviceType: String(msg.fromDeviceType || 'android'),
          fromClientKey: known?.clientKey
        });
        break;
      }
      case 'PAIR_REJECT':
        this.callbacks.onError?.(String(msg.message || '对方拒绝了配对请求'));
        break;
      case 'PAIR_ESTABLISHED':
        await this.startSession(
          String(msg.sessionId || ''),
          String(msg.relayToken || ''),
          String(msg.targetPeer || ''),
          String(msg.fromName || '已配对设备'),
          String(msg.fromDeviceType || ''),
          Boolean(msg.initiator)
        );
        break;
      case 'SDP_OFFER':
        await this.onRemoteSdpOffer(msgSessionId, msg.payload as RTCSessionDescriptionInit);
        break;
      case 'SDP_ANSWER':
        await this.onRemoteSdpAnswer(msgSessionId, msg.payload as RTCSessionDescriptionInit);
        break;
      case 'ICE_CANDIDATE':
        await this.onRemoteIceCandidate(msgSessionId, msg.payload as RTCIceCandidateInit);
        break;
      case 'ECDH_PUBKEY':
        await this.onRemoteEcdhKey(msgSessionId, msg.payload as JsonWebKey);
        break;
      case 'RELAY_FALLBACK':
        if (this.strictLanOnly) {
          if (this.iceTimer !== null) {
            window.clearTimeout(this.iceTimer);
            this.iceTimer = null;
          }
          this.channelMode = 'lan_failed';
          this.emitSessionState(false);
          this.callbacks.onError?.(
            '对方请求切换跨网加密转发，已按「严格仅局域网直连」拦截服务器流量；若你同意本次走跨网纯内存加密转发，请点击「临时开启跨网加密转发」。'
          );
          break;
        }
        await this.activateRelayFallback(false);
        break;
      case 'ERROR':
        this.callbacks.onError?.(String(msg.message || '信令服务返回错误'));
        break;
      case 'PONG':
        break;
    }
  }

  private async startSession(
    sessionId: string,
    relayToken: string,
    remotePeerId: string,
    remotePeerName: string,
    remoteDeviceType: string,
    initiator: boolean
  ): Promise<void> {
    const preservedOffer =
      this.pendingRemoteOffer?.sessionId === sessionId ? this.pendingRemoteOffer.offer : null;
    const preservedIce = this.pendingRemoteIce.filter((c) => c.sessionId === sessionId);
    const preservedJwk =
      this.pendingRemoteJwk?.sessionId === sessionId ? this.pendingRemoteJwk.jwk : null;

    this.teardownSessionTransport(true);
    this.sessionId = sessionId;
    this.relayToken = relayToken;
    this.remotePeerId = remotePeerId;
    this.remotePeerName = remotePeerName;
    this.remoteDeviceType = remoteDeviceType;
    this.serverRelayBytes = 0;
    this.icePathSummary = '';
    this.channelMode = 'connecting';
    this.emitSessionState(false);

    if (typeof RTCPeerConnection !== 'undefined') {
      // Always include domestic STUN for pure P2P discovery (0 B server relay traffic).
      // ICE RFC 8445 prioritizes LAN host candidates first, while STUN resolves Chrome mDNS (.local) & NAT hairpinning.
      const pc = new RTCPeerConnection({
        iceServers: DOMESTIC_ICE_SERVERS
      });
      this.pc = pc;

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          if (this.strictLanOnly && isVirtualProxyIceCandidate(ev.candidate.candidate)) {
            return;
          }
          this.sendSignal({
            type: 'ICE_CANDIDATE',
            sessionId,
            targetPeer: remotePeerId,
            payload: ev.candidate.toJSON()
          });
        }
      };

      pc.ondatachannel = (ev) => {
        this.bindDataChannel(ev.channel);
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          void this.handleLanConnectionFailure();
        }
      };

      this.iceTimer = window.setTimeout(() => {
        if (this.channelMode === 'connecting') {
          void this.handleLanConnectionFailure();
        }
      }, ICE_TIMEOUT_MS);

      if (initiator) {
        const primary = pc.createDataChannel('liuxia-transfer', { ordered: true });
        this.bindDataChannel(primary);
        // 4 parallel reliable-unordered bulk SCTP channels: 100% reliable (no maxRetransmits) with
        // zero Head-of-Line stalls; both ends reassemble by chunkIndex before hashing & saving.
        for (let i = 1; i <= EXTRA_DATA_LANE_COUNT; i++) {
          const lane = pc.createDataChannel(`liuxia-data-${i}`, { ordered: false });
          this.bindDataChannel(lane);
        }
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.sendSignal({
          type: 'SDP_OFFER',
          sessionId,
          targetPeer: remotePeerId,
          payload: offer
        });
      } else if (preservedOffer) {
        await this.onRemoteSdpOffer(sessionId, preservedOffer);
      }

      if (preservedIce.length > 0) {
        for (const item of preservedIce) {
          await this.onRemoteIceCandidate(sessionId, item.candidate);
        }
      }
    } else {
      await this.handleLanConnectionFailure();
    }

    if (typeof crypto !== 'undefined' && crypto.subtle) {
      try {
        const { keyPair, publicJwk } = await generateRelayKeyPair();
        if (this.sessionId !== sessionId) return;
        this.ecdhKeyPair = keyPair;
        this.sendSignal({
          type: 'ECDH_PUBKEY',
          sessionId,
          targetPeer: remotePeerId,
          payload: publicJwk
        });
        if (preservedJwk) {
          await this.onRemoteEcdhKey(sessionId, preservedJwk);
        } else if (this.pendingRemoteJwk?.sessionId === sessionId) {
          const jwk = this.pendingRemoteJwk.jwk;
          this.pendingRemoteJwk = null;
          await this.onRemoteEcdhKey(sessionId, jwk);
        }
      } catch {
        this.ecdhKeyPair = null;
      }
    }
  }

  private async handleLanConnectionFailure(): Promise<void> {
    if (this.channelMode === 'lan_webrtc' || this.channelMode === 'relay_encrypted') return;
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }

    if (this.strictLanOnly) {
      this.channelMode = 'lan_failed';
      this.emitSessionState(false);
      this.callbacks.onError?.(
        '未能建立局域网点对点直连（请检查是否连接同一 Wi-Fi 或路由器是否开启了 AP 隔离）。已按你的设置严格阻止消耗服务器流量；若确实跨网，可点击开启「临时跨网加密转发」。'
      );
      return;
    }
    await this.activateRelayFallback(true);
  }

  private async onRemoteSdpOffer(sessionId: string, offer: RTCSessionDescriptionInit): Promise<void> {
    if (!offer) return;
    if (!this.pc || this.sessionId !== sessionId) {
      this.pendingRemoteOffer = { sessionId, offer };
      return;
    }
    try {
      await this.pc.setRemoteDescription(new RTCSessionDescription(offer));
      this.remoteDescReady = true;
      await this.flushPendingIce(sessionId);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.sendSignal({
        type: 'SDP_ANSWER',
        sessionId: this.sessionId,
        targetPeer: this.remotePeerId,
        payload: answer
      });
    } catch {
      await this.handleLanConnectionFailure();
    }
  }

  private async onRemoteSdpAnswer(sessionId: string, answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc || !answer || this.sessionId !== sessionId) return;
    try {
      await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
      this.remoteDescReady = true;
      await this.flushPendingIce(sessionId);
    } catch {
      await this.handleLanConnectionFailure();
    }
  }

  private async onRemoteIceCandidate(sessionId: string, candidate: RTCIceCandidateInit): Promise<void> {
    if (!candidate) return;
    if (this.strictLanOnly && isVirtualProxyIceCandidate(candidate.candidate)) {
      return;
    }
    if (!this.pc || this.sessionId !== sessionId || !this.remoteDescReady) {
      this.pendingRemoteIce.push({ sessionId, candidate });
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // ignore late/duplicate ICE candidate
    }
  }

  private async flushPendingIce(sessionId: string): Promise<void> {
    if (!this.pc || !this.remoteDescReady) return;
    const queued = this.pendingRemoteIce.filter((c) => c.sessionId === sessionId);
    this.pendingRemoteIce = this.pendingRemoteIce.filter((c) => c.sessionId !== sessionId);
    for (const item of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(item.candidate));
      } catch {
        // ignore invalid candidate
      }
    }
  }

  private async onRemoteEcdhKey(sessionId: string, remoteJwk: JsonWebKey): Promise<void> {
    if (!remoteJwk) return;
    if (!this.ecdhKeyPair || this.sessionId !== sessionId) {
      this.pendingRemoteJwk = { sessionId, jwk: remoteJwk };
      return;
    }
    try {
      this.relayAesKey = await deriveRelayAesKey(this.ecdhKeyPair.privateKey, remoteJwk);
      this.tryMarkRelayEncryptedReady();
    } catch {
      this.relayAesKey = null;
      this.callbacks.onError?.('端到端加密密钥协商失败，已阻止明文转发');
    }
  }

  private tryMarkRelayEncryptedReady(): void {
    if (this.relayOpen && this.relayAesKey && this.channelMode !== 'relay_encrypted') {
      this.channelMode = 'relay_encrypted';
      this.emitSessionState(true);
    }
  }

  private enqueueIncomingControl(msg: Record<string, unknown>): Promise<void> {
    this.rxQueue = this.rxQueue
      .then(() => this.handleAppControl(msg))
      .catch((err) => {
        this.callbacks.onError?.(err instanceof Error ? err.message : '处理控制消息失败');
      });
    return this.rxQueue;
  }

  private enqueueIncomingBinary(raw: Uint8Array): Promise<void> {
    this.rxQueue = this.rxQueue
      .then(() => this.handleBinaryChunk(raw))
      .catch((err) => {
        this.callbacks.onError?.(err instanceof Error ? err.message : '接收文件分片失败');
      });
    return this.rxQueue;
  }

  private bindDataChannel(dc: RTCDataChannel): void {
    const isPrimary = dc.label === 'liuxia-transfer' || (!this.dc && !dc.label.startsWith('liuxia-data-'));
    if (isPrimary) {
      this.dc = dc;
    }
    if (!this.dataLanes.includes(dc)) {
      this.dataLanes.push(dc);
    }

    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LANE_LOW_WATER_BYTES;

    const handleOpen = () => {
      if (isPrimary) {
        if (this.iceTimer !== null) {
          window.clearTimeout(this.iceTimer);
          this.iceTimer = null;
        }
        this.channelMode = 'lan_webrtc';
        this.serverRelayBytes = 0;
        this.emitSessionState(true);
        void this.inspectActiveIcePath(this.pc);
      }
    };
    dc.onopen = handleOpen;
    if (dc.readyState === 'open') {
      handleOpen();
    }

    dc.onclose = () => {
      this.dataLanes = this.dataLanes.filter((lane) => lane !== dc);
      if (this.dc === dc && this.channelMode === 'lan_webrtc') {
        const msg = '局域网直连通道已断开，请重新配对';
        this.failActiveTransfersOnDisconnect(msg);
        this.callbacks.onError?.(msg);
        this.channelMode = 'idle';
        this.emitSessionState(false);
      }
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          void this.enqueueIncomingControl(JSON.parse(ev.data));
        } catch {
          // ignore malformed control json
        }
      } else if (ev.data instanceof ArrayBuffer) {
        const raw = new Uint8Array(ev.data);
        if (this.activeReceive && !this.activeReceive.targetDir) {
          try {
            const readyToFinalize = this.handleBinaryChunkSyncBlob(raw);
            if (readyToFinalize) {
              this.rxQueue = this.rxQueue
                .then(() =>
                  this.finalizeReceivedFile(
                    readyToFinalize.transferId,
                    readyToFinalize.fileId,
                    readyToFinalize.expectedSha
                  )
                )
                .catch((err) => {
                  this.callbacks.onError?.(err instanceof Error ? err.message : '完成接收文件失败');
                });
            }
          } catch (err) {
            this.callbacks.onError?.(err instanceof Error ? err.message : '接收文件分片失败');
          }
        } else {
          void this.enqueueIncomingBinary(raw);
        }
      }
    };
  }

  private async activateRelayFallback(notifyPeer: boolean): Promise<void> {
    if (this.channelMode === 'relay_encrypted' || this.relayWs || !this.sessionId || !this.relayToken) {
      return;
    }
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }
    for (const lane of this.dataLanes) {
      try {
        lane.close();
      } catch {
        // ignore
      }
    }
    this.dataLanes = [];
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;

    if (typeof crypto === 'undefined' || !crypto.subtle) {
      this.channelMode = 'lan_failed';
      this.emitSessionState(false);
      this.callbacks.onError?.('当前页面处于非 HTTPS 环境，无法进行端到端加密密钥协商，请使用 HTTPS 访问或手机端纯内网双向传');
      return;
    }

    if (notifyPeer) {
      this.sendSignal({
        type: 'RELAY_FALLBACK',
        sessionId: this.sessionId,
        targetPeer: this.remotePeerId
      });
    }

    const base = this.lastBaseOrigin || window.location.origin;
    const wsOrigin = base.replace(/^http/i, 'ws');
    const url = `${wsOrigin}/api/v1/ws/relay/${encodeURIComponent(
      this.sessionId
    )}?token=${encodeURIComponent(this.relayToken)}`;

    const rws = new WebSocket(url);
    rws.binaryType = 'arraybuffer';
    this.relayWs = rws;

    rws.onopen = () => {
      this.relayOpen = true;
      this.tryMarkRelayEncryptedReady();
    };

    rws.onerror = () => {
      if (this.relayWs === rws) {
        this.callbacks.onError?.('无法建立跨网转发连接（服务器可能已关闭跨网转发或并发已满），请改用同一 Wi-Fi 局域网直连');
      }
    };

    rws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const rawText = ev.data;
        this.rxQueue = this.rxQueue
          .then(async () => {
            if (!this.relayAesKey) throw new Error('加密密钥尚未就绪，拒绝明文消息');
            const plainText = await decryptRelayText(this.relayAesKey, rawText);
            await this.handleAppControl(JSON.parse(plainText));
          })
          .catch((err) => {
            this.callbacks.onError?.(err instanceof Error ? err.message : '转发加密消息校验失败');
          });
      } else if (ev.data instanceof ArrayBuffer) {
        const rawBuf = new Uint8Array(ev.data);
        this.serverRelayBytes += rawBuf.byteLength;
        const now = performance.now();
        if (now - this.lastRelayUiEmitAt >= 400 && this.channelMode === 'relay_encrypted') {
          this.lastRelayUiEmitAt = now;
          this.emitSessionState(true);
        }
        this.rxQueue = this.rxQueue
          .then(async () => {
            if (!this.relayAesKey) throw new Error('加密密钥尚未就绪，拒绝明文分片');
            const plainBin = await decryptRelayBinary(this.relayAesKey, rawBuf);
            await this.handleBinaryChunk(plainBin);
          })
          .catch((err) => {
            this.callbacks.onError?.(err instanceof Error ? err.message : '转发加密分片校验失败');
          });
      }
    };

    rws.onclose = (ev) => {
      if (this.relayWs === rws) {
        this.relayWs = null;
        this.relayOpen = false;
        const disconnectMsg =
          ev.reason === 'relay_disabled'
            ? '服务器已关闭跨网加密转发，当前仅支持局域网点对点直连'
            : ev.reason === 'admin_disconnected'
              ? '管理员已断开当前跨网转发连接，请改用局域网直连或重新配对'
              : '跨网加密转发连接已断开，请重新配对';
        this.failActiveTransfersOnDisconnect(disconnectMsg);
        this.callbacks.onError?.(disconnectMsg);
        this.channelMode = 'idle';
        this.emitSessionState(false);
      }
    };
  }

  private async sendAppControl(obj: Record<string, unknown>): Promise<void> {
    const raw = JSON.stringify(obj);
    if (this.channelMode === 'lan_webrtc') {
      if (!this.dc || this.dc.readyState !== 'open') {
        throw new Error('局域网控制通道已断开');
      }
      this.dc.send(raw);
      return;
    }
    if (this.channelMode === 'relay_encrypted') {
      if (!this.relayWs || this.relayWs.readyState !== WebSocket.OPEN) {
        throw new Error('跨网加密转发通道已断开');
      }
      if (!this.relayAesKey) {
        throw new Error('端到端加密尚未完成握手，拒绝明文发送');
      }
      this.relayWs.send(await encryptRelayText(this.relayAesKey, raw));
      return;
    }
    throw new Error('传输通道尚未建立或已断开');
  }

  private getOpenBulkLanes(): RTCDataChannel[] {
    const bulks = this.dataLanes.filter((l) => l !== this.dc && l.readyState === 'open');
    if (bulks.length > 0) return bulks;
    if (this.dc && this.dc.readyState === 'open') return [this.dc];
    return [];
  }

  private async waitForAnyLaneEvent(lanes: RTCDataChannel[], fallbackMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false;
      let timerId = 0;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timerId);
        for (const l of lanes) {
          l.removeEventListener('bufferedamountlow', finish);
          l.removeEventListener('close', finish);
        }
        resolve();
      };
      for (const l of lanes) {
        l.addEventListener('bufferedamountlow', finish, { once: true });
        l.addEventListener('close', finish, { once: true });
      }
      timerId = window.setTimeout(finish, fallbackMs);
    });
  }

  private async waitUntilAllLanesDrained(
    lanes: Iterable<RTCDataChannel>,
    isCancelled: () => boolean
  ): Promise<void> {
    const list = Array.from(lanes);
    if (list.length === 0) return;
    const deadline = performance.now() + SEND_STALL_TIMEOUT_MS;
    while (!isCancelled()) {
      let anyBuffered = false;
      for (const lane of list) {
        if (this.channelMode !== 'lan_webrtc' || lane.readyState !== 'open') {
          throw new Error('局域网数据通道中断，已终止传输以防止文件残缺');
        }
        if (lane.bufferedAmount > 0) {
          anyBuffered = true;
        }
      }
      if (!anyBuffered) return;
      if (performance.now() >= deadline) {
        throw new Error('局域网传输缓冲超时（对端接收停滞），已中止以防截断');
      }
      await this.waitForAnyLaneEvent(list, 12);
    }
  }

  private resolveSendChunkSize(): number {
    if (this.channelMode === 'relay_encrypted') {
      return RELAY_FAST_CHUNK_SIZE;
    }
    const maxMsg = this.pc?.sctp?.maxMessageSize ?? 0;
    if (maxMsg >= 65_536) {
      return LAN_FAST_CHUNK_SIZE;
    }
    return DEFAULT_CHUNK_SIZE;
  }

  private trySendLanFast(frame: Uint8Array, usedLanes: Set<RTCDataChannel>): boolean {
    if (this.channelMode !== 'lan_webrtc') {
      return false;
    }
    const lanes = this.getOpenBulkLanes();
    if (lanes.length === 0) {
      return false;
    }
    let bestLane = lanes[0];
    let bestBuf = bestLane.bufferedAmount;
    let totalBuf = 0;
    for (const l of lanes) {
      const b = l.bufferedAmount;
      totalBuf += b;
      if (b < bestBuf) {
        bestBuf = b;
        bestLane = l;
      }
    }
    if (bestBuf > LANE_HIGH_WATER_BYTES || totalBuf > AGGREGATE_HIGH_WATER_BYTES) {
      return false;
    }
    if (bestLane.readyState !== 'open') {
      return false;
    }
    if (frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength) {
      bestLane.send(frame.buffer as ArrayBuffer);
    } else {
      bestLane.send(toArrayBuffer(frame));
    }
    usedLanes.add(bestLane);
    return true;
  }

  private async sendRelayEncryptedBatch(
    frames: Uint8Array[],
    isCancelled: () => boolean
  ): Promise<void> {
    if (!this.relayAesKey) {
      throw new Error('端到端加密尚未完成握手，拒绝明文转发');
    }
    const baseCounter = this.relayEncCounter;
    this.relayEncCounter += frames.length;
    // Encrypt up to 4 x 128 KB chunks concurrently on WebCrypto native C++ threads
    const encryptedList = await Promise.all(
      frames.map((f, idx) => encryptRelayBinary(this.relayAesKey!, f, baseCounter + idx))
    );
    const deadline = performance.now() + SEND_STALL_TIMEOUT_MS;
    for (const enc of encryptedList) {
      if (isCancelled()) return;
      while (
        this.relayWs &&
        this.relayWs.readyState === WebSocket.OPEN &&
        this.relayWs.bufferedAmount > RELAY_HIGH_WATER_BYTES
      ) {
        if (isCancelled()) return;
        if (performance.now() >= deadline) {
          throw new Error('跨网转发发送超时，请检查网络连接');
        }
        await new Promise((r) => window.setTimeout(r, 8));
      }
      if (isCancelled()) return;
      const ws = this.relayWs;
      if (!ws || ws.readyState !== WebSocket.OPEN || this.channelMode !== 'relay_encrypted') {
        throw new Error('跨网加密转发连接已断开');
      }
      this.serverRelayBytes += enc.byteLength;
      if (enc.byteOffset === 0 && enc.byteLength === enc.buffer.byteLength) {
        ws.send(enc.buffer as ArrayBuffer);
      } else {
        ws.send(toArrayBuffer(enc));
      }
    }
    const now = performance.now();
    if (now - this.lastRelayUiEmitAt >= 400 && this.channelMode === 'relay_encrypted') {
      this.lastRelayUiEmitAt = now;
      this.emitSessionState(true);
    }
  }

  private async sendBinaryPayload(
    frame: Uint8Array,
    usedLanes: Set<RTCDataChannel>,
    isCancelled: () => boolean
  ): Promise<void> {
    if (this.channelMode === 'lan_webrtc') {
      const deadline = performance.now() + SEND_STALL_TIMEOUT_MS;
      let waited = false;
      while (!isCancelled()) {
        const lanes = this.getOpenBulkLanes();
        if (lanes.length === 0 || this.channelMode !== 'lan_webrtc') {
          throw new Error('局域网数据通道已断开，请重新配对后再试');
        }
        let bestLane = lanes[0];
        let bestBuf = bestLane.bufferedAmount;
        let totalBuf = 0;
        for (const l of lanes) {
          const b = l.bufferedAmount;
          totalBuf += b;
          if (b < bestBuf) {
            bestBuf = b;
            bestLane = l;
          }
        }
        const laneLimit = waited ? LANE_LOW_WATER_BYTES : LANE_HIGH_WATER_BYTES;
        const aggLimit = waited ? AGGREGATE_LOW_WATER_BYTES : AGGREGATE_HIGH_WATER_BYTES;
        if (bestBuf <= laneLimit && totalBuf <= aggLimit) {
          if (bestLane.readyState !== 'open' || this.channelMode !== 'lan_webrtc') {
            throw new Error('局域网数据通道已断开，已中止传输');
          }
          if (frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength) {
            bestLane.send(frame.buffer as ArrayBuffer);
          } else {
            bestLane.send(toArrayBuffer(frame));
          }
          usedLanes.add(bestLane);
          return;
        }
        waited = true;
        if (performance.now() >= deadline) {
          throw new Error('局域网传输缓冲超时（对端接收停滞），已中止以防截断');
        }
        await this.waitForAnyLaneEvent(lanes, 10);
      }
      return;
    }

    if (this.channelMode === 'relay_encrypted') {
      if (!this.relayAesKey) {
        throw new Error('端到端加密尚未完成握手，拒绝明文转发');
      }
      const deadline = performance.now() + SEND_STALL_TIMEOUT_MS;
      while (this.relayWs && this.relayWs.readyState === WebSocket.OPEN && this.relayWs.bufferedAmount > LANE_HIGH_WATER_BYTES) {
        if (isCancelled()) return;
        if (performance.now() >= deadline) {
          throw new Error('跨网转发发送超时，请检查网络连接');
        }
        await new Promise((r) => window.setTimeout(r, 12));
      }
      if (isCancelled()) return;
      const ws = this.relayWs;
      if (!ws || ws.readyState !== WebSocket.OPEN || this.channelMode !== 'relay_encrypted') {
        throw new Error('跨网加密转发连接已断开');
      }
      const enc = await encryptRelayBinary(this.relayAesKey, frame, this.relayEncCounter++);
      this.serverRelayBytes += enc.byteLength;
      const now = performance.now();
      if (now - this.lastRelayUiEmitAt >= 400 && this.channelMode === 'relay_encrypted') {
        this.lastRelayUiEmitAt = now;
        this.emitSessionState(true);
      }
      if (enc.byteOffset === 0 && enc.byteLength === enc.buffer.byteLength) {
        ws.send(enc.buffer as ArrayBuffer);
      } else {
        ws.send(toArrayBuffer(enc));
      }
      return;
    }

    throw new Error('传输通道已断开');
  }

  private async handleAppControl(msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case 'FILE_OFFER': {
        const rawLanUrl = msg.lanWorkbenchUrl ? String(msg.lanWorkbenchUrl) : '';
        const safeLanUrl = rawLanUrl && isSafePrivateLanHttpUrl(rawLanUrl) ? rawLanUrl : undefined;
        this.callbacks.onFileOffer?.({
          transferId: String(msg.transferId || ''),
          senderName: String(msg.senderName || this.remotePeerName),
          items: (msg.items as FileOfferItem[]) || [],
          totalSize: Number(msg.totalSize || 0),
          lanWorkbenchUrl: safeLanUrl
        });
        break;
      }

      case 'FILE_ACCEPT': {
        const transferId = String(msg.transferId || '');
        const acceptedIds = new Set<number>((msg.acceptedFileIds as number[]) || []);
        // Dispatch file streaming onto independent txQueue so incoming TRANSFER_CANCEL/FILE_ACK/TEXT never deadlock!
        this.txQueue = this.txQueue
          .then(() => this.streamAcceptedFiles(transferId, acceptedIds))
          .catch((err) => {
            this.callbacks.onError?.(err instanceof Error ? err.message : '发送文件失败');
          });
        break;
      }

      case 'FILE_REJECT': {
        const transferId = String(msg.transferId || '');
        const rejected = this.pendingSendOffers.get(transferId);
        if (rejected) {
          rejected.cancelled = true;
          for (const [fid, f] of rejected.files.entries()) {
            this.callbacks.onProgress?.({
              transferId,
              fileId: fid,
              fileName: sanitizeFileName(f.name),
              direction: 'send',
              transferredBytes: 0,
              totalBytes: f.size,
              bytesPerSec: 0,
              status: 'cancelled'
            });
          }
          this.pendingSendOffers.delete(transferId);
        }
        this.callbacks.onError?.(String(msg.reason || '对方拒绝接收文件'));
        break;
      }

      case 'TRANSFER_CANCEL': {
        const transferId = String(msg.transferId || '');
        const pending = this.pendingSendOffers.get(transferId);
        if (pending) {
          pending.cancelled = true;
          if (!pending.started) {
            for (const [fid, f] of pending.files.entries()) {
              this.callbacks.onProgress?.({
                transferId,
                fileId: fid,
                fileName: sanitizeFileName(f.name),
                direction: 'send',
                transferredBytes: 0,
                totalBytes: f.size,
                bytesPerSec: 0,
                status: 'cancelled'
              });
            }
            this.pendingSendOffers.delete(transferId);
          }
        }
        this.callbacks.onOfferCancelled?.(transferId);
        if (this.activeReceive?.transferId === transferId) {
          const rx = this.activeReceive;
          for (const [fid, item] of rx.items.entries()) {
            this.callbacks.onProgress?.({
              transferId,
              fileId: fid,
              fileName: rx.finalNames.get(fid) || sanitizeFileName(item.name),
              direction: 'receive',
              transferredBytes: rx.receivedBytes.get(fid) || 0,
              totalBytes: item.size,
              bytesPerSec: 0,
              status: 'cancelled'
            });
          }
          await this.abortActiveReceive();
        }
        this.callbacks.onError?.(String(msg.reason || '传输已取消'));
        break;
      }

      case 'FILE_ACK': {
        const transferId = String(msg.transferId || '');
        const fileId = Number(msg.fileId || 0);
        const verified = Boolean(msg.verified);
        const key = `${transferId}_${fileId}`;
        const meta = this.awaitingAck.get(key);
        this.awaitingAck.delete(key);
        if (meta) {
          this.callbacks.onProgress?.({
            transferId,
            fileId,
            fileName: meta.fileName,
            direction: 'send',
            transferredBytes: meta.totalBytes,
            totalBytes: meta.totalBytes,
            bytesPerSec: 0,
            status: verified ? 'done' : 'error',
            sha256: meta.sha256,
            verified,
            error: verified ? undefined : '对方校验未通过，文件可能已损坏，请重新发送'
          });
          if (!verified) {
            this.callbacks.onError?.(`「${meta.fileName}」对端完整性校验未通过，请重新发送`);
          }
        }
        break;
      }

      case 'FILE_DONE': {
        const transferId = String(msg.transferId || '');
        const fileId = Number(msg.fileId || 0);
        const expectedSha = String(msg.sha256 || '');
        const totalChunks = Number(msg.totalChunks || 0);
        const rx = this.activeReceive;
        if (rx && rx.transferId === transferId && totalChunks > 0) {
          const nextIdx = rx.nextChunkIndex.get(fileId) || 0;
          if (nextIdx < totalChunks) {
            rx.deferredDone.set(fileId, { expectedSha, totalChunks });
            break;
          }
        }
        await this.finalizeReceivedFile(transferId, fileId, expectedSha);
        break;
      }

      case 'TEXT_MESSAGE':
        this.callbacks.onTextMessage?.({
          id: String(msg.id || Date.now()),
          sender: 'peer',
          text: String(msg.text || ''),
          timestamp: Number(msg.timestamp || Date.now())
        });
        break;

      case 'LAN_TURBO_INFO': {
        const rawUrl = String(msg.url || '');
        const safeUrl = rawUrl && isSafePrivateLanHttpUrl(rawUrl) ? rawUrl : '';
        const errMsg = msg.error
          ? String(msg.error)
          : rawUrl && !safeUrl
            ? '收到非私网局域网直连地址，已按安全策略拦截'
            : undefined;
        this.callbacks.onLanTurboInfo?.({
          url: safeUrl,
          error: errMsg
        });
        break;
      }

      case 'REQUEST_LAN_TURBO':
        void this.sendAppControl({
          type: 'LAN_TURBO_INFO',
          url: '',
          error: '网页端无法启动本地 HTTP 端口，网页互传已默认走 4 通道 WebRTC 局域网直连'
        }).catch(() => {});
        break;
    }
  }

  private async streamAcceptedFiles(transferId: string, acceptedIds: Set<number>): Promise<void> {
    const entry = this.pendingSendOffers.get(transferId);
    if (!entry || entry.cancelled) {
      this.pendingSendOffers.delete(transferId);
      try {
        await this.sendAppControl({
          type: 'TRANSFER_CANCEL',
          transferId,
          reason: '发送方已取消该传输'
        });
      } catch {
        // ignore
      }
      return;
    }
    entry.started = true;
    const tHash = hashTransferId(transferId);
    const orderedFiles = Array.from(entry.files.entries()).filter(([fid]) => acceptedIds.has(fid));

    const markRemaining = (startIdx: number, status: 'cancelled' | 'error', errMsg?: string) => {
      for (let i = startIdx; i < orderedFiles.length; i++) {
        const [remId, remFile] = orderedFiles[i];
        this.callbacks.onProgress?.({
          transferId,
          fileId: remId,
          fileName: sanitizeFileName(remFile.name),
          direction: 'send',
          transferredBytes: 0,
          totalBytes: remFile.size,
          bytesPerSec: 0,
          status,
          error: errMsg
        });
      }
    };

    for (let idx = 0; idx < orderedFiles.length; idx++) {
      const [fileId, file] = orderedFiles[idx];
      if (entry.cancelled) {
        markRemaining(idx, 'cancelled');
        break;
      }
      const startTime = performance.now();
      const speedWin: SpeedWindow = { samples: [{ t: startTime, b: 0 }] };
      let lastUiUpdate = 0;
      const safeName = sanitizeFileName(file.name);
      const streamHasher = new AsyncStreamingSha256();
      let offset = 0;
      let chunkIndex = 0;
      const usedLanes = new Set<RTCDataChannel>();

      try {
        // Double-buffered 8 MB disk read-ahead: while batch N pumps into WebRTC/Relay,
        // batch N+1 is already reading from disk in parallel.
        let readPos = 0;
        const scheduleNextRead = (): Promise<ArrayBuffer> | null => {
          if (readPos >= file.size) return null;
          const end = Math.min(readPos + DISK_READ_BATCH_BYTES, file.size);
          const slice = file.slice(readPos, end);
          readPos = end;
          return readBlobArrayBuffer(slice);
        };

        let nextBatchPromise = scheduleNextRead();
        let framesSinceYield = 0;

        while (nextBatchPromise && !entry.cancelled) {
          const batchBuffer = await nextBatchPromise;
          if (entry.cancelled) break;
          // Immediately kick off next 8 MB read-ahead before transmitting current batch
          nextBatchPromise = scheduleNextRead();

          const batchBytes = new Uint8Array(batchBuffer);
          const chunkSize = this.resolveSendChunkSize();
          let localOff = 0;

          if (this.channelMode === 'relay_encrypted') {
            while (localOff < batchBytes.byteLength && !entry.cancelled) {
              const pipeFrames: Uint8Array[] = [];
              let pipeBytes = 0;
              for (let k = 0; k < RELAY_ENCRYPT_PIPELINE_BATCH && localOff < batchBytes.byteLength; k++) {
                const nextLocal = Math.min(localOff + chunkSize, batchBytes.byteLength);
                const sliceBytes = batchBytes.subarray(localOff, nextLocal);
                pipeFrames.push(encodeChunkFrame(tHash, fileId, chunkIndex++, sliceBytes));
                pipeBytes += sliceBytes.byteLength;
                localOff = nextLocal;
              }
              await this.sendRelayEncryptedBatch(pipeFrames, () => entry.cancelled);
              offset += pipeBytes;
              const now = performance.now();
              if (now - lastUiUpdate >= PROGRESS_THROTTLE_MS || offset >= file.size) {
                lastUiUpdate = now;
                this.callbacks.onProgress?.({
                  transferId,
                  fileId,
                  fileName: safeName,
                  direction: 'send',
                  transferredBytes: offset,
                  totalBytes: file.size,
                  bytesPerSec: recordSpeedSample(speedWin, now, offset, startTime),
                  status: 'active'
                });
              }
            }
          } else {
            while (localOff < batchBytes.byteLength && !entry.cancelled) {
              const nextLocal = Math.min(localOff + chunkSize, batchBytes.byteLength);
              const sliceBytes = batchBytes.subarray(localOff, nextLocal);
              const frame = encodeChunkFrame(tHash, fileId, chunkIndex++, sliceBytes);
              if (!this.trySendLanFast(frame, usedLanes)) {
                await this.sendBinaryPayload(frame, usedLanes, () => entry.cancelled);
                framesSinceYield = 0;
              } else if (++framesSinceYield >= 32) {
                framesSinceYield = 0;
                await yieldToMain();
              }
              offset += sliceBytes.byteLength;
              localOff = nextLocal;

              const now = performance.now();
              if (now - lastUiUpdate >= PROGRESS_THROTTLE_MS || offset >= file.size) {
                lastUiUpdate = now;
                this.callbacks.onProgress?.({
                  transferId,
                  fileId,
                  fileName: safeName,
                  direction: 'send',
                  transferredBytes: offset,
                  totalBytes: file.size,
                  bytesPerSec: recordSpeedSample(speedWin, now, offset, startTime),
                  status: 'active'
                });
              }
            }
          }

          // Zero-copy transfer of the 8 MB ArrayBuffer to the background SHA-256 Web Worker
          // right after all chunks were copied into WebRTC/WebSocket buffers (0 ms main-thread hashing!)
          if (!entry.cancelled) {
            streamHasher.updateTransfer(batchBuffer);
          }
        }

        if (entry.cancelled) {
          streamHasher.abort();
          this.callbacks.onProgress?.({
            transferId,
            fileId,
            fileName: safeName,
            direction: 'send',
            transferredBytes: offset,
            totalBytes: file.size,
            bytesPerSec: 0,
            status: 'cancelled'
          });
          markRemaining(idx + 1, 'cancelled');
          break;
        }

        // Compute SHA-256 in worker while waiting for SCTP bulk lanes to drain in parallel!
        const shaPromise = streamHasher.finalize();
        if (usedLanes.size > 0) {
          await this.waitUntilAllLanesDrained(usedLanes, () => entry.cancelled);
          if (entry.cancelled) {
            this.callbacks.onProgress?.({
              transferId,
              fileId,
              fileName: safeName,
              direction: 'send',
              transferredBytes: offset,
              totalBytes: file.size,
              bytesPerSec: 0,
              status: 'cancelled'
            });
            markRemaining(idx + 1, 'cancelled');
            break;
          }
        }

        const sha = await shaPromise;
        this.awaitingAck.set(`${transferId}_${fileId}`, {
          fileName: safeName,
          totalBytes: file.size,
          sha256: sha
        });
        await this.sendAppControl({
          type: 'FILE_DONE',
          transferId,
          fileId,
          sha256: sha,
          totalChunks: chunkIndex
        });

        this.callbacks.onProgress?.({
          transferId,
          fileId,
          fileName: safeName,
          direction: 'send',
          transferredBytes: file.size,
          totalBytes: file.size,
          bytesPerSec: Math.round(file.size / Math.max(0.05, (performance.now() - startTime) / 1000)),
          status: 'done',
          sha256: sha,
          verified: false
        });
        if (this.channelMode === 'lan_webrtc' || this.channelMode === 'relay_encrypted') {
          this.emitSessionState(true);
        }
      } catch (err) {
        streamHasher.abort();
        const msg = err instanceof Error ? err.message : '发送中断，请重新配对后再试';
        entry.cancelled = true;
        this.callbacks.onProgress?.({
          transferId,
          fileId,
          fileName: safeName,
          direction: 'send',
          transferredBytes: offset,
          totalBytes: file.size,
          bytesPerSec: 0,
          status: 'error',
          verified: false,
          error: msg
        });
        markRemaining(idx + 1, 'error', msg);
        this.callbacks.onError?.(msg);
        try {
          await this.sendAppControl({
            type: 'TRANSFER_CANCEL',
            transferId,
            reason: msg
          });
        } catch {
          // ignore if channel already closed
        }
        break;
      }
    }

    this.pendingSendOffers.delete(transferId);
  }

  private async pickUniqueTargetName(
    dir: FileSystemDirectoryHandle,
    rawName: string,
    usedNames: Set<string>
  ): Promise<string> {
    const existing = new Set<string>(usedNames);
    let candidate = resolveUniqueFileName(rawName, existing);
    for (let attempt = 0; attempt < 1000; attempt++) {
      try {
        await dir.getFileHandle(candidate, { create: false });
        existing.add(candidate);
        candidate = resolveUniqueFileName(rawName, existing);
      } catch {
        usedNames.add(candidate);
        return candidate;
      }
    }
    usedNames.add(candidate);
    return candidate;
  }

  private async flushWriteBuffer(
    rx: PendingReceiveState,
    fileId: number,
    writer: FileSystemWritableFileStream
  ): Promise<void> {
    const buf = rx.writeBuffers.get(fileId);
    if (!buf || buf.bytes === 0) return;
    const hasher = rx.hashers.get(fileId);
    if (buf.parts.length === 1) {
      const only = buf.parts[0];
      hasher?.updateCopy(only);
      await writer.write(toArrayBuffer(only));
    } else {
      const merged = new Uint8Array(buf.bytes);
      let off = 0;
      for (const p of buf.parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
      hasher?.updateCopy(merged);
      await writer.write(merged.buffer);
    }
    buf.parts = [];
    buf.bytes = 0;
  }

  private initBlobReceiveFile(rx: PendingReceiveState, fileId: number, item: FileOfferItem): void {
    const start = performance.now();
    rx.startedAt.set(fileId, start);
    rx.speedWindows.set(fileId, { samples: [{ t: start, b: 0 }] });
    const useHwHash =
      typeof crypto !== 'undefined' && Boolean(crypto.subtle) && item.size > 0 && item.size <= HARDWARE_HASH_MAX_BYTES;
    rx.hashers.set(fileId, useHwHash ? null : new AsyncStreamingSha256());
    const finalName = resolveUniqueFileName(item.name, rx.usedNames);
    rx.usedNames.add(finalName);
    rx.finalNames.set(fileId, finalName);
    rx.chunks.set(fileId, []);
    rx.blobAccumulators.set(fileId, { parts: [], bytes: 0 });
    rx.pendingChunks.set(fileId, new Map());
    rx.nextChunkIndex.set(fileId, 0);
  }

  private flushBlobAccumulator(rx: PendingReceiveState, fileId: number): void {
    const acc = rx.blobAccumulators.get(fileId);
    if (!acc || acc.bytes === 0) return;
    const list = rx.chunks.get(fileId);
    if (!list) return;
    const merged = new Uint8Array(acc.bytes);
    let off = 0;
    for (const p of acc.parts) {
      merged.set(p, off);
      off += p.byteLength;
    }
    rx.hashers.get(fileId)?.updateCopy(merged);
    list.push(merged);
    acc.parts = [];
    acc.bytes = 0;
  }

  private handleBinaryChunkSyncBlob(
    raw: Uint8Array
  ): { transferId: string; fileId: number; expectedSha: string } | null {
    const rx = this.activeReceive;
    if (!rx || rx.targetDir) return null;
    const frame = decodeChunkFrame(raw);
    if (frame.transferHash !== rx.transferHash) return null;
    const item = rx.items.get(frame.fileId);
    if (!item) return null;

    if (!rx.startedAt.has(frame.fileId)) {
      this.initBlobReceiveFile(rx, frame.fileId, item);
    }

    const pending = rx.pendingChunks.get(frame.fileId)!;
    // Zero-copy view into ev.data buffer; flushBlobAccumulator compacts into clean 8 MB blocks before Blob assembly
    pending.set(frame.chunkIndex, frame.payload);

    let nextIdx = rx.nextChunkIndex.get(frame.fileId) || 0;
    const acc = rx.blobAccumulators.get(frame.fileId)!;
    let addedBytes = 0;

    while (pending.has(nextIdx)) {
      const chunk = pending.get(nextIdx)!;
      pending.delete(nextIdx);
      acc.parts.push(chunk);
      acc.bytes += chunk.byteLength;
      if (acc.bytes >= BLOB_COMPACT_BATCH_BYTES) {
        this.flushBlobAccumulator(rx, frame.fileId);
      }
      addedBytes += chunk.byteLength;
      nextIdx++;
    }
    rx.nextChunkIndex.set(frame.fileId, nextIdx);

    if (addedBytes > 0) {
      const total = (rx.receivedBytes.get(frame.fileId) || 0) + addedBytes;
      rx.receivedBytes.set(frame.fileId, total);

      const now = performance.now();
      const lastUi = rx.lastUiUpdateAt.get(frame.fileId) || 0;
      if (now - lastUi >= PROGRESS_THROTTLE_MS || total >= item.size) {
        rx.lastUiUpdateAt.set(frame.fileId, now);
        const displayName = rx.finalNames.get(frame.fileId) || sanitizeFileName(item.name);
        const start = rx.startedAt.get(frame.fileId) || now;
        let win = rx.speedWindows.get(frame.fileId);
        if (!win) {
          win = { samples: [{ t: start, b: 0 }] };
          rx.speedWindows.set(frame.fileId, win);
        }
        this.callbacks.onProgress?.({
          transferId: rx.transferId,
          fileId: frame.fileId,
          fileName: displayName,
          direction: 'receive',
          transferredBytes: total,
          totalBytes: item.size,
          bytesPerSec: recordSpeedSample(win, now, total, start),
          status: 'active'
        });
      }
    }

    const deferred = rx.deferredDone.get(frame.fileId);
    if (deferred && nextIdx >= deferred.totalChunks) {
      rx.deferredDone.delete(frame.fileId);
      return {
        transferId: rx.transferId,
        fileId: frame.fileId,
        expectedSha: deferred.expectedSha
      };
    }
    return null;
  }

  private async handleBinaryChunk(raw: Uint8Array): Promise<void> {
    const rx = this.activeReceive;
    if (!rx) return;
    if (!rx.targetDir) {
      const readyToFinalize = this.handleBinaryChunkSyncBlob(raw);
      if (readyToFinalize) {
        await this.finalizeReceivedFile(
          readyToFinalize.transferId,
          readyToFinalize.fileId,
          readyToFinalize.expectedSha
        );
      }
      return;
    }

    const frame = decodeChunkFrame(raw);
    if (frame.transferHash !== rx.transferHash) return;
    const item = rx.items.get(frame.fileId);
    if (!item) return;

    if (!rx.startedAt.has(frame.fileId)) {
      const start = performance.now();
      rx.startedAt.set(frame.fileId, start);
      rx.speedWindows.set(frame.fileId, { samples: [{ t: start, b: 0 }] });
      rx.hashers.set(frame.fileId, new AsyncStreamingSha256());
      rx.pendingChunks.set(frame.fileId, new Map());
      rx.nextChunkIndex.set(frame.fileId, 0);
      try {
        const finalName = await this.pickUniqueTargetName(rx.targetDir, item.name, rx.usedNames);
        rx.finalNames.set(frame.fileId, finalName);
        const fh = await rx.targetDir.getFileHandle(finalName, { create: true });
        const writer = await fh.createWritable();
        rx.writers.set(frame.fileId, writer);
        rx.writeBuffers.set(frame.fileId, { parts: [], bytes: 0 });
      } catch (dirErr) {
        rx.writers.set(frame.fileId, null);
        rx.chunks.set(frame.fileId, []);
        this.callbacks.onError?.(
          dirErr instanceof Error
            ? `无法写入所选目录（${dirErr.message}），本次将改为浏览器默认下载`
            : '所选目录写入权限已失效，本次将改为浏览器默认下载'
        );
      }
    }

    const pending = rx.pendingChunks.get(frame.fileId)!;
    pending.set(frame.chunkIndex, frame.payload);

    let nextIdx = rx.nextChunkIndex.get(frame.fileId) || 0;
    const writer = rx.writers.get(frame.fileId);
    const hasher = rx.hashers.get(frame.fileId);
    let addedBytes = 0;

    while (pending.has(nextIdx)) {
      const payload = pending.get(nextIdx)!;
      pending.delete(nextIdx);
      if (writer) {
        const buf = rx.writeBuffers.get(frame.fileId)!;
        buf.parts.push(payload);
        buf.bytes += payload.byteLength;
        if (buf.bytes >= DISK_WRITE_BATCH_BYTES) {
          try {
            await this.flushWriteBuffer(rx, frame.fileId, writer);
          } catch (writeErr) {
            await this.abortSingleReceiveFile(
              rx,
              frame.fileId,
              item,
              writeErr instanceof Error ? `写入目录失败：${writeErr.message}` : '写入目标目录失败（可能空间不足或授权已失效）'
            );
            return;
          }
        }
      } else {
        hasher?.updateCopy(payload);
        const list = rx.chunks.get(frame.fileId) || [];
        list.push(payload);
        rx.chunks.set(frame.fileId, list);
      }
      addedBytes += payload.byteLength;
      nextIdx++;
    }
    rx.nextChunkIndex.set(frame.fileId, nextIdx);

    if (addedBytes > 0) {
      const next = (rx.receivedBytes.get(frame.fileId) || 0) + addedBytes;
      rx.receivedBytes.set(frame.fileId, next);
      const now = performance.now();
      const lastUi = rx.lastUiUpdateAt.get(frame.fileId) || 0;
      if (now - lastUi >= PROGRESS_THROTTLE_MS || next >= item.size) {
        rx.lastUiUpdateAt.set(frame.fileId, now);
        const displayName = rx.finalNames.get(frame.fileId) || sanitizeFileName(item.name);
        const start = rx.startedAt.get(frame.fileId) || now;
        let win = rx.speedWindows.get(frame.fileId);
        if (!win) {
          win = { samples: [{ t: start, b: 0 }] };
          rx.speedWindows.set(frame.fileId, win);
        }
        this.callbacks.onProgress?.({
          transferId: rx.transferId,
          fileId: frame.fileId,
          fileName: displayName,
          direction: 'receive',
          transferredBytes: next,
          totalBytes: item.size,
          bytesPerSec: recordSpeedSample(win, now, next, start),
          status: 'active'
        });
      }
    }

    const deferred = rx.deferredDone.get(frame.fileId);
    if (deferred && nextIdx >= deferred.totalChunks) {
      rx.deferredDone.delete(frame.fileId);
      await this.finalizeReceivedFile(rx.transferId, frame.fileId, deferred.expectedSha);
    }
  }

  private async abortSingleReceiveFile(
    rx: PendingReceiveState,
    fileId: number,
    item: FileOfferItem,
    reason: string
  ): Promise<void> {
    const finalName = rx.finalNames.get(fileId) || sanitizeFileName(item.name);
    const writer = rx.writers.get(fileId);
    if (writer) {
      try {
        await writer.abort();
      } catch {
        // ignore
      }
      if (rx.targetDir) {
        try {
          await rx.targetDir.removeEntry(finalName);
        } catch {
          // ignore
        }
      }
    }
    rx.writers.delete(fileId);
    rx.writeBuffers.delete(fileId);
    rx.blobAccumulators.delete(fileId);
    rx.chunks.delete(fileId);
    rx.pendingChunks.delete(fileId);
    rx.nextChunkIndex.delete(fileId);
    rx.deferredDone.delete(fileId);
    rx.hashers.get(fileId)?.abort();
    rx.hashers.delete(fileId);
    rx.speedWindows.delete(fileId);
    rx.items.delete(fileId);
    if (rx.items.size === 0 && this.activeReceive === rx) {
      this.activeReceive = null;
    }

    this.callbacks.onProgress?.({
      transferId: rx.transferId,
      fileId,
      fileName: finalName,
      direction: 'receive',
      transferredBytes: rx.receivedBytes.get(fileId) || 0,
      totalBytes: item.size,
      bytesPerSec: 0,
      status: 'error',
      verified: false,
      error: reason
    });
    this.callbacks.onError?.(reason);
    try {
      await this.sendAppControl({
        type: 'FILE_ACK',
        transferId: rx.transferId,
        fileId,
        verified: false
      });
    } catch {
      // ignore
    }
  }

  private async finalizeReceivedFile(
    transferId: string,
    fileId: number,
    expectedSha: string
  ): Promise<void> {
    const rx = this.activeReceive;
    if (!rx || rx.transferId !== transferId) return;
    const item = rx.items.get(fileId);
    if (!item) return;

    const finalName =
      rx.finalNames.get(fileId) ||
      (rx.targetDir
        ? await this.pickUniqueTargetName(rx.targetDir, item.name, rx.usedNames)
        : resolveUniqueFileName(item.name, rx.usedNames));
    rx.usedNames.add(finalName);

    let writer = rx.writers.get(fileId) ?? null;
    // Ensure 0-byte files still create their target file when targetDir is configured
    if (!writer && rx.targetDir && item.size === 0 && !rx.startedAt.has(fileId)) {
      try {
        const fh = await rx.targetDir.getFileHandle(finalName, { create: true });
        writer = await fh.createWritable();
        rx.writers.set(fileId, writer);
        rx.writeBuffers.set(fileId, { parts: [], bytes: 0 });
      } catch {
        writer = null;
      }
    }

    this.flushBlobAccumulator(rx, fileId);
    const parts = rx.chunks.get(fileId) || [];
    const streamHasher = rx.hashers.get(fileId);
    const totalReceived = rx.receivedBytes.get(fileId) || 0;

    let blob: Blob | null = null;
    let actualSha = '';
    let diskWriteErrMsg = '';
    if (!writer) {
      if (totalReceived === 0) {
        actualSha = new StreamingSha256().hex();
        streamHasher?.abort();
        blob = new Blob([], { type: item.mime || 'application/octet-stream' });
      } else if (!streamHasher && typeof crypto !== 'undefined' && crypto.subtle) {
        const totalLen = parts.reduce((acc, p) => acc + p.byteLength, 0);
        const merged = new Uint8Array(totalLen);
        let offset = 0;
        for (const p of parts) {
          merged.set(p, offset);
          offset += p.byteLength;
        }
        parts.length = 0;
        actualSha = await sha256Hex(merged);
        blob = new Blob([merged.buffer], { type: item.mime || 'application/octet-stream' });
      } else {
        actualSha = streamHasher ? await streamHasher.finalize() : new StreamingSha256().hex();
        // Compacted 8 MB Uint8Array blocks already have clean buffer bounds -> zero double-copy!
        blob = new Blob(parts as BlobPart[], { type: item.mime || 'application/octet-stream' });
        parts.length = 0;
      }
    } else {
      // Flush remaining buffered bytes FIRST so their bytes are fed to the worker hasher before finalize!
      try {
        await this.flushWriteBuffer(rx, fileId, writer);
      } catch (err) {
        diskWriteErrMsg =
          err instanceof Error ? `写入本地文件失败：${err.message}` : '写入本地文件失败（空间不足或权限失效）';
      }
      actualSha = streamHasher ? await streamHasher.finalize() : new StreamingSha256().hex();
    }

    const sizeMatches = item.size <= 0 ? totalReceived === 0 : totalReceived === item.size;
    const shaMatches = !expectedSha || actualSha.toLowerCase() === expectedSha.toLowerCase();
    const verified = sizeMatches && shaMatches;

    let savedToDirectory = false;
    if (writer) {
      if (verified && !diskWriteErrMsg) {
        try {
          await writer.close();
          savedToDirectory = true;
        } catch (err) {
          diskWriteErrMsg =
            err instanceof Error ? `写入本地文件失败：${err.message}` : '写入本地文件失败（空间不足或权限失效）';
          try {
            await writer.abort();
          } catch {
            // ignore
          }
          if (rx.targetDir) {
            try {
              await rx.targetDir.removeEntry(finalName);
            } catch {
              // ignore
            }
          }
        }
      } else {
        try {
          await writer.abort();
        } catch {
          // ignore
        }
        if (rx.targetDir) {
          try {
            await rx.targetDir.removeEntry(finalName);
          } catch {
            // ignore
          }
        }
      }
    }
    const finalVerified = verified && !diskWriteErrMsg;
    rx.writeBuffers.delete(fileId);
    rx.blobAccumulators.delete(fileId);

    let blobUrl: string | undefined;
    if (!savedToDirectory && finalVerified && blob) {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined') {
        blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = finalName;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    }

    rx.chunks.delete(fileId);
    rx.pendingChunks.delete(fileId);
    rx.nextChunkIndex.delete(fileId);
    rx.deferredDone.delete(fileId);
    rx.writers.delete(fileId);
    rx.hashers.delete(fileId);
    rx.speedWindows.delete(fileId);
    rx.items.delete(fileId);
    if (rx.items.size === 0 && this.activeReceive === rx) {
      this.activeReceive = null;
    }

    try {
      await this.sendAppControl({
        type: 'FILE_ACK',
        transferId,
        fileId,
        verified: finalVerified
      });
    } catch {
      // ignore if channel closed right after final byte
    }

    const verifyErr = diskWriteErrMsg
      ? diskWriteErrMsg
      : !sizeMatches
        ? `文件传输不完整（实收 ${totalReceived} 字节 / 应为 ${item.size} 字节），已自动拦截损坏文件`
        : '文件完整性校验未通过，已自动丢弃损坏文件';
    if (diskWriteErrMsg) {
      this.callbacks.onError?.(diskWriteErrMsg);
    }

    this.callbacks.onProgress?.({
      transferId,
      fileId,
      fileName: finalName,
      direction: 'receive',
      transferredBytes: totalReceived,
      totalBytes: item.size,
      bytesPerSec: 0,
      status: finalVerified ? 'done' : 'error',
      sha256: actualSha,
      verified: finalVerified,
      error: finalVerified ? undefined : verifyErr
    });

    this.callbacks.onFileReceived?.({
      id: `${transferId}_${fileId}`,
      transferId,
      fileId,
      name: finalName,
      size: totalReceived,
      mime: item.mime || 'application/octet-stream',
      sha256: actualSha,
      verified: finalVerified,
      savedToDirectory,
      blobUrl,
      receivedAt: Date.now()
    });
    if (this.channelMode === 'lan_webrtc' || this.channelMode === 'relay_encrypted') {
      this.emitSessionState(true);
    }
  }
}
