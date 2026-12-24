import {
  DEFAULT_CHUNK_SIZE,
  decodeChunkFrame,
  encodeChunkFrame,
  hashTransferId,
  sha256Hex,
  toArrayBuffer
} from './frame';
import { sanitizeFileName } from './filename';

export type ChannelMode = 'idle' | 'connecting' | 'lan_webrtc' | 'relay_encrypted';

export interface DiscoveredPeer {
  peerId: string;
  name: string;
  deviceType: 'android' | 'desktop' | 'mobile';
}

export interface IncomingPairRequest {
  fromPeerId: string;
  fromName: string;
  fromDeviceType: string;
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
    channelMode: ChannelMode;
    sessionId: string;
  }) => void;
  onFileOffer?: (offer: FileOffer) => void;
  onProgress?: (progress: TransferProgress) => void;
  onFileReceived?: (record: ReceivedFileRecord) => void;
  onTextMessage?: (msg: ChatTextMessage) => void;
  onError?: (message: string) => void;
}

interface PendingReceiveState {
  transferId: string;
  transferHash: number;
  items: Map<number, FileOfferItem>;
  writers: Map<number, FileSystemWritableFileStream | null>;
  chunks: Map<number, Uint8Array[]>;
  receivedBytes: Map<number, number>;
  startedAt: Map<number, number>;
  targetDir: FileSystemDirectoryHandle | null;
  usedNames: Set<string>;
}

const ICE_TIMEOUT_MS = 5000;
const HIGH_WATER_BYTES = 1024 * 1024;
const LOW_WATER_BYTES = 256 * 1024;

export class TransferClient {
  private ws: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private iceTimer: number | null = null;

  private peerId = '';
  private deviceName: string;
  private deviceType: 'desktop' | 'mobile';
  private sessionId = '';
  private relayToken = '';
  private remotePeerId = '';
  private remotePeerName = '';
  private channelMode: ChannelMode = 'idle';

  // End-to-end encryption for zero-disk server relay fallback (ECDH P-256 + AES-256-GCM)
  private ecdhKeyPair: CryptoKeyPair | null = null;
  private relayAesKey: CryptoKey | null = null;
  private relayEncCounter = 1;

  private pendingSendOffers = new Map<
    string,
    { files: Map<number, File>; cancelled: boolean }
  >();
  private activeReceive: PendingReceiveState | null = null;

  constructor(
    deviceName: string,
    deviceType: 'desktop' | 'mobile',
    private callbacks: TransferClientCallbacks
  ) {
    this.deviceName = deviceName;
    this.deviceType = deviceType;
  }

  connect(baseOrigin = window.location.origin): void {
    this.disconnect();
    const wsOrigin = baseOrigin.replace(/^http/i, 'ws');
    const url = `${wsOrigin}/api/v1/ws/signal?name=${encodeURIComponent(
      this.deviceName
    )}&deviceType=${encodeURIComponent(this.deviceType)}`;

    const ws = new WebSocket(url);
    this.ws = ws;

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
      this.callbacks.onError?.('信令连接中断，正在等待重新连接');
    };
    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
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
    if (!files.length || this.channelMode === 'idle' || this.channelMode === 'connecting') {
      this.callbacks.onError?.('请先与对方设备完成配对后再发送文件');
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

    this.pendingSendOffers.set(transferId, { files: fileMap, cancelled: false });
    await this.sendAppControl({
      type: 'FILE_OFFER',
      transferId,
      senderName: this.deviceName,
      items,
      totalSize
    });
    return transferId;
  }

  async acceptOffer(
    offer: FileOffer,
    targetDir: FileSystemDirectoryHandle | null = null
  ): Promise<void> {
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
      chunks: new Map(),
      receivedBytes: new Map(),
      startedAt: new Map(),
      targetDir,
      usedNames: new Set()
    };

    await this.sendAppControl({
      type: 'FILE_ACCEPT',
      transferId: offer.transferId,
      acceptedFileIds: offer.items.map((i) => i.fileId)
    });
  }

  async rejectOffer(transferId: string): Promise<void> {
    await this.sendAppControl({
      type: 'FILE_REJECT',
      transferId,
      reason: '接收方已取消保存'
    });
  }

  async cancelTransfer(transferId: string): Promise<void> {
    const sending = this.pendingSendOffers.get(transferId);
    if (sending) {
      sending.cancelled = true;
    }
    if (this.activeReceive?.transferId === transferId) {
      for (const writer of this.activeReceive.writers.values()) {
        if (writer) {
          try {
            await writer.abort();
          } catch {
            // ignore
          }
        }
      }
      this.activeReceive = null;
    }
    await this.sendAppControl({
      type: 'TRANSFER_CANCEL',
      transferId,
      reason: '用户主动取消传输'
    });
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

  disconnectSession(): void {
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }
    this.dc?.close();
    this.pc?.close();
    this.relayWs?.close();
    this.dc = null;
    this.pc = null;
    this.relayWs = null;
    this.relayAesKey = null;
    this.ecdhKeyPair = null;
    this.sessionId = '';
    this.relayToken = '';
    this.channelMode = 'idle';
    this.callbacks.onSessionState?.({
      connected: false,
      peerName: '',
      channelMode: 'idle',
      sessionId: ''
    });
  }

  disconnect(): void {
    this.disconnectSession();
    this.ws?.close();
    this.ws = null;
  }

  getPeerId(): string {
    return this.peerId;
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private async handleSignalMessage(msg: Record<string, unknown>): Promise<void> {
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
      case 'PEERS':
        this.callbacks.onPeers?.((msg.peers as DiscoveredPeer[]) || []);
        break;
      case 'PAIR_REQUEST':
        this.callbacks.onPairRequest?.({
          fromPeerId: String(msg.fromPeerId || ''),
          fromName: String(msg.fromName || '未知设备'),
          fromDeviceType: String(msg.fromDeviceType || 'android')
        });
        break;
      case 'PAIR_REJECT':
        this.callbacks.onError?.(String(msg.message || '对方拒绝了配对请求'));
        break;
      case 'PAIR_ESTABLISHED':
        await this.startSession(
          String(msg.sessionId || ''),
          String(msg.relayToken || ''),
          String(msg.targetPeer || ''),
          String(msg.fromName || '已配对设备'),
          Boolean(msg.initiator)
        );
        break;
      case 'SDP_OFFER':
        await this.onRemoteSdpOffer(msg.payload as RTCSessionDescriptionInit);
        break;
      case 'SDP_ANSWER':
        if (this.pc && msg.payload) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
        }
        break;
      case 'ICE_CANDIDATE':
        if (this.pc && msg.payload) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
          } catch {
            // ignore late ICE candidates after fallback
          }
        }
        break;
      case 'ECDH_PUBKEY':
        await this.onRemoteEcdhKey(msg.payload as JsonWebKey);
        break;
      case 'RELAY_FALLBACK':
        await this.activateRelayFallback(false);
        break;
      case 'ERROR':
        this.callbacks.onError?.(String(msg.message || '信令服务返回错误'));
        break;
    }
  }

  private async startSession(
    sessionId: string,
    relayToken: string,
    remotePeerId: string,
    remotePeerName: string,
    initiator: boolean
  ): Promise<void> {
    this.disconnectSession();
    this.sessionId = sessionId;
    this.relayToken = relayToken;
    this.remotePeerId = remotePeerId;
    this.remotePeerName = remotePeerName;
    this.channelMode = 'connecting';
    this.callbacks.onSessionState?.({
      connected: false,
      peerName: remotePeerName,
      channelMode: 'connecting',
      sessionId
    });

    // Generate ECDH keypair upfront so relay fallback is end-to-end encrypted immediately
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      try {
        this.ecdhKeyPair = await crypto.subtle.generateKey(
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveKey']
        );
        const pubJwk = await crypto.subtle.exportKey('jwk', this.ecdhKeyPair.publicKey);
        this.sendSignal({
          type: 'ECDH_PUBKEY',
          sessionId,
          targetPeer: remotePeerId,
          payload: pubJwk
        });
      } catch {
        this.ecdhKeyPair = null;
      }
    }

    if (typeof RTCPeerConnection === 'undefined') {
      await this.activateRelayFallback(true);
      return;
    }

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    this.pc = pc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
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
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        void this.activateRelayFallback(true);
      }
    };

    this.iceTimer = window.setTimeout(() => {
      if (this.channelMode === 'connecting') {
        void this.activateRelayFallback(true);
      }
    }, ICE_TIMEOUT_MS);

    if (initiator) {
      const dc = pc.createDataChannel('liuxia-transfer', { ordered: true });
      this.bindDataChannel(dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal({
        type: 'SDP_OFFER',
        sessionId,
        targetPeer: remotePeerId,
        payload: offer
      });
    }
  }

  private async onRemoteSdpOffer(offer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc || !offer) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.sendSignal({
      type: 'SDP_ANSWER',
      sessionId: this.sessionId,
      targetPeer: this.remotePeerId,
      payload: answer
    });
  }

  private async onRemoteEcdhKey(remoteJwk: JsonWebKey): Promise<void> {
    if (!this.ecdhKeyPair || !remoteJwk) return;
    try {
      const remotePub = await crypto.subtle.importKey(
        'jwk',
        remoteJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      this.relayAesKey = await crypto.subtle.deriveKey(
        { name: 'ECDH', public: remotePub },
        this.ecdhKeyPair.privateKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    } catch {
      this.relayAesKey = null;
    }
  }

  private bindDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER_BYTES;

    dc.onopen = () => {
      if (this.iceTimer !== null) {
        window.clearTimeout(this.iceTimer);
        this.iceTimer = null;
      }
      this.channelMode = 'lan_webrtc';
      this.callbacks.onSessionState?.({
        connected: true,
        peerName: this.remotePeerName,
        channelMode: 'lan_webrtc',
        sessionId: this.sessionId
      });
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        void this.handleAppControl(JSON.parse(ev.data));
      } else if (ev.data instanceof ArrayBuffer) {
        void this.handleBinaryChunk(new Uint8Array(ev.data));
      }
    };
  }

  private async activateRelayFallback(notifyPeer: boolean): Promise<void> {
    if (this.channelMode === 'relay_encrypted' || !this.sessionId || !this.relayToken) {
      return;
    }
    if (this.iceTimer !== null) {
      window.clearTimeout(this.iceTimer);
      this.iceTimer = null;
    }
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;

    if (notifyPeer) {
      this.sendSignal({
        type: 'RELAY_FALLBACK',
        sessionId: this.sessionId,
        targetPeer: this.remotePeerId
      });
    }

    const wsOrigin = window.location.origin.replace(/^http/i, 'ws');
    const url = `${wsOrigin}/api/v1/ws/relay/${encodeURIComponent(
      this.sessionId
    )}?token=${encodeURIComponent(this.relayToken)}`;

    const rws = new WebSocket(url);
    rws.binaryType = 'arraybuffer';
    this.relayWs = rws;

    rws.onopen = () => {
      this.channelMode = 'relay_encrypted';
      this.callbacks.onSessionState?.({
        connected: true,
        peerName: this.remotePeerName,
        channelMode: 'relay_encrypted',
        sessionId: this.sessionId
      });
    };

    rws.onmessage = async (ev) => {
      if (typeof ev.data === 'string') {
        const plainText = await this.maybeDecryptText(ev.data);
        await this.handleAppControl(JSON.parse(plainText));
      } else if (ev.data instanceof ArrayBuffer) {
        const plainBin = await this.maybeDecryptBinary(new Uint8Array(ev.data));
        await this.handleBinaryChunk(plainBin);
      }
    };

    rws.onclose = () => {
      if (this.relayWs === rws) {
        this.channelMode = 'idle';
        this.callbacks.onSessionState?.({
          connected: false,
          peerName: '',
          channelMode: 'idle',
          sessionId: ''
        });
      }
    };
  }

  private async sendAppControl(obj: Record<string, unknown>): Promise<void> {
    const raw = JSON.stringify(obj);
    if (this.channelMode === 'lan_webrtc' && this.dc && this.dc.readyState === 'open') {
      this.dc.send(raw);
      return;
    }
    if (this.channelMode === 'relay_encrypted' && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      this.relayWs.send(await this.maybeEncryptText(raw));
    }
  }

  private async sendBinaryPayload(frame: Uint8Array): Promise<void> {
    if (this.channelMode === 'lan_webrtc' && this.dc && this.dc.readyState === 'open') {
      if (this.dc.bufferedAmount > HIGH_WATER_BYTES) {
        await new Promise<void>((resolve) => {
          const dc = this.dc!;
          const onLow = () => {
            dc.removeEventListener('bufferedamountlow', onLow);
            resolve();
          };
          dc.addEventListener('bufferedamountlow', onLow);
          window.setTimeout(() => {
            dc.removeEventListener('bufferedamountlow', onLow);
            resolve();
          }, 50);
        });
      }
      this.dc.send(toArrayBuffer(frame));
      return;
    }
    if (this.channelMode === 'relay_encrypted' && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      while (this.relayWs.bufferedAmount > HIGH_WATER_BYTES) {
        await new Promise((r) => window.setTimeout(r, 15));
      }
      const enc = await this.maybeEncryptBinary(frame);
      this.relayWs.send(toArrayBuffer(enc));
    }
  }

  private async handleAppControl(msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case 'FILE_OFFER':
        this.callbacks.onFileOffer?.({
          transferId: String(msg.transferId || ''),
          senderName: String(msg.senderName || this.remotePeerName),
          items: (msg.items as FileOfferItem[]) || [],
          totalSize: Number(msg.totalSize || 0)
        });
        break;

      case 'FILE_ACCEPT': {
        const transferId = String(msg.transferId || '');
        const acceptedIds = new Set<number>((msg.acceptedFileIds as number[]) || []);
        await this.streamAcceptedFiles(transferId, acceptedIds);
        break;
      }

      case 'FILE_REJECT': {
        const transferId = String(msg.transferId || '');
        this.pendingSendOffers.delete(transferId);
        this.callbacks.onError?.(String(msg.reason || '对方拒绝接收文件'));
        break;
      }

      case 'TRANSFER_CANCEL': {
        const transferId = String(msg.transferId || '');
        const pending = this.pendingSendOffers.get(transferId);
        if (pending) pending.cancelled = true;
        if (this.activeReceive?.transferId === transferId) {
          this.activeReceive = null;
        }
        this.callbacks.onError?.(String(msg.reason || '传输已取消'));
        break;
      }

      case 'FILE_DONE': {
        const transferId = String(msg.transferId || '');
        const fileId = Number(msg.fileId || 0);
        const expectedSha = String(msg.sha256 || '');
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
    }
  }

  private async streamAcceptedFiles(transferId: string, acceptedIds: Set<number>): Promise<void> {
    const entry = this.pendingSendOffers.get(transferId);
    if (!entry) return;
    const tHash = hashTransferId(transferId);

    for (const [fileId, file] of entry.files.entries()) {
      if (!acceptedIds.has(fileId) || entry.cancelled) continue;
      const startTime = performance.now();
      const sha = await sha256Hex(file);
      let offset = 0;
      let chunkIndex = 0;

      while (offset < file.size && !entry.cancelled) {
        const end = Math.min(offset + DEFAULT_CHUNK_SIZE, file.size);
        const sliceBuf = await file.slice(offset, end).arrayBuffer();
        const frame = encodeChunkFrame(tHash, fileId, chunkIndex, new Uint8Array(sliceBuf));
        await this.sendBinaryPayload(frame);
        offset = end;
        chunkIndex++;

        const elapsedSec = Math.max(0.05, (performance.now() - startTime) / 1000);
        this.callbacks.onProgress?.({
          transferId,
          fileId,
          fileName: sanitizeFileName(file.name),
          direction: 'send',
          transferredBytes: offset,
          totalBytes: file.size,
          bytesPerSec: Math.round(offset / elapsedSec),
          status: 'active'
        });
      }

      if (entry.cancelled) {
        this.callbacks.onProgress?.({
          transferId,
          fileId,
          fileName: sanitizeFileName(file.name),
          direction: 'send',
          transferredBytes: offset,
          totalBytes: file.size,
          bytesPerSec: 0,
          status: 'cancelled'
        });
        break;
      }

      await this.sendAppControl({
        type: 'FILE_DONE',
        transferId,
        fileId,
        sha256: sha
      });

      this.callbacks.onProgress?.({
        transferId,
        fileId,
        fileName: sanitizeFileName(file.name),
        direction: 'send',
        transferredBytes: file.size,
        totalBytes: file.size,
        bytesPerSec: Math.round(file.size / Math.max(0.05, (performance.now() - startTime) / 1000)),
        status: 'done',
        sha256: sha,
        verified: true
      });
    }

    this.pendingSendOffers.delete(transferId);
  }

  private async handleBinaryChunk(raw: Uint8Array): Promise<void> {
    const rx = this.activeReceive;
    if (!rx) return;
    const frame = decodeChunkFrame(raw);
    if (frame.transferHash !== rx.transferHash) return;

    const item = rx.items.get(frame.fileId);
    if (!item) return;

    if (!rx.startedAt.has(frame.fileId)) {
      rx.startedAt.set(frame.fileId, performance.now());
      if (rx.targetDir) {
        try {
          const safeName = sanitizeFileName(item.name);
          const fh = await rx.targetDir.getFileHandle(safeName, { create: true });
          const writer = await fh.createWritable();
          rx.writers.set(frame.fileId, writer);
        } catch {
          rx.writers.set(frame.fileId, null);
        }
      }
    }

    const writer = rx.writers.get(frame.fileId);
    const payloadCopy = new Uint8Array(frame.payload);
    if (writer) {
      await writer.write(toArrayBuffer(payloadCopy));
    }
    const list = rx.chunks.get(frame.fileId) || [];
    list.push(payloadCopy);
    rx.chunks.set(frame.fileId, list);

    const prev = rx.receivedBytes.get(frame.fileId) || 0;
    const next = prev + payloadCopy.byteLength;
    rx.receivedBytes.set(frame.fileId, next);

    const elapsedSec = Math.max(0.05, (performance.now() - (rx.startedAt.get(frame.fileId) || performance.now())) / 1000);
    this.callbacks.onProgress?.({
      transferId: rx.transferId,
      fileId: frame.fileId,
      fileName: sanitizeFileName(item.name),
      direction: 'receive',
      transferredBytes: next,
      totalBytes: item.size,
      bytesPerSec: Math.round(next / elapsedSec),
      status: 'active'
    });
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

    const writer = rx.writers.get(fileId);
    let savedToDirectory = false;
    if (writer) {
      await writer.close();
      savedToDirectory = true;
    }

    const parts = rx.chunks.get(fileId) || [];
    const blob = new Blob(
      parts.map((p) => toArrayBuffer(p)),
      { type: item.mime || 'application/octet-stream' }
    );
    const actualSha = await sha256Hex(blob);
    const verified = !expectedSha || actualSha.toLowerCase() === expectedSha.toLowerCase();

    const safeName = sanitizeFileName(item.name);
    let blobUrl: string | undefined;
    if (!savedToDirectory) {
      blobUrl = URL.createObjectURL(blob);
      // Trigger native browser download after user explicitly confirmed saving
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = safeName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    rx.chunks.delete(fileId);
    rx.writers.delete(fileId);

    this.callbacks.onProgress?.({
      transferId,
      fileId,
      fileName: safeName,
      direction: 'receive',
      transferredBytes: item.size,
      totalBytes: item.size,
      bytesPerSec: 0,
      status: verified ? 'done' : 'error',
      sha256: actualSha,
      verified,
      error: verified ? undefined : 'SHA-256 完整性校验未通过'
    });

    this.callbacks.onFileReceived?.({
      id: `${transferId}_${fileId}`,
      transferId,
      fileId,
      name: safeName,
      size: blob.size,
      mime: item.mime || 'application/octet-stream',
      sha256: actualSha,
      verified,
      savedToDirectory,
      blobUrl,
      receivedAt: Date.now()
    });
  }

  private async maybeEncryptText(plain: string): Promise<string> {
    if (!this.relayAesKey) return plain;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      this.relayAesKey,
      toArrayBuffer(new TextEncoder().encode(plain))
    );
    return JSON.stringify({
      _enc: 1,
      iv: btoa(String.fromCharCode(...iv)),
      ct: btoa(String.fromCharCode(...new Uint8Array(ct)))
    });
  }

  private async maybeDecryptText(raw: string): Promise<string> {
    if (!this.relayAesKey) return raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed._enc === 1 && parsed.iv && parsed.ct) {
        const iv = Uint8Array.from(atob(parsed.iv), (c) => c.charCodeAt(0));
        const ct = Uint8Array.from(atob(parsed.ct), (c) => c.charCodeAt(0));
        const pt = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: toArrayBuffer(iv) },
          this.relayAesKey,
          toArrayBuffer(ct)
        );
        return new TextDecoder().decode(pt);
      }
    } catch {
      // fall through for plaintext control frames
    }
    return raw;
  }

  private async maybeEncryptBinary(plain: Uint8Array): Promise<Uint8Array> {
    if (!this.relayAesKey) return plain;
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv.subarray(0, 8));
    new DataView(iv.buffer).setUint32(8, this.relayEncCounter++ >>> 0, false);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, this.relayAesKey, toArrayBuffer(plain))
    );
    const out = new Uint8Array(1 + 12 + ct.byteLength);
    out[0] = 0xee;
    out.set(iv, 1);
    out.set(ct, 13);
    return out;
  }

  private async maybeDecryptBinary(raw: Uint8Array): Promise<Uint8Array> {
    if (!this.relayAesKey || raw.byteLength < 29 || raw[0] !== 0xee) return raw;
    const iv = raw.subarray(1, 13);
    const ct = raw.subarray(13);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      this.relayAesKey,
      toArrayBuffer(ct)
    );
    return new Uint8Array(pt);
  }
}
