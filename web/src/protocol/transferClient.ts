import {
  DEFAULT_CHUNK_SIZE,
  decodeChunkFrame,
  encodeChunkFrame,
  hashTransferId,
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

export type ChannelMode = 'idle' | 'connecting' | 'lan_webrtc' | 'lan_failed' | 'relay_encrypted';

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
    serverRelayBytes: number;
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
  writeBuffers: Map<number, { parts: Uint8Array[]; bytes: number }>;
  finalNames: Map<number, string>;
  hashers: Map<number, StreamingSha256>;
  chunks: Map<number, Uint8Array[]>;
  receivedBytes: Map<number, number>;
  startedAt: Map<number, number>;
  lastUiUpdateAt: Map<number, number>;
  targetDir: FileSystemDirectoryHandle | null;
  usedNames: Set<string>;
}

const ICE_TIMEOUT_MS = 10_000;
// 8 MB / 2 MB WebRTC SCTP watermarks keep Gigabit LAN pipelines saturated without starving
const HIGH_WATER_BYTES = 8 * 1024 * 1024;
const LOW_WATER_BYTES = 2 * 1024 * 1024;
const DISK_READ_BATCH_BYTES = 4 * 1024 * 1024;
const DISK_WRITE_BATCH_BYTES = 2 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 100;
const SIGNAL_HEARTBEAT_MS = 25_000;

// Domestic-reachable STUN endpoints alongside pure LAN host candidates (never rely on blocked Google STUN)
const DOMESTIC_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478', 'stun:stun.chat.bilibili.com:3478'] }
];

export class TransferClient {
  private ws: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private iceTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private manualDisconnect = false;
  private lastBaseOrigin = '';

  private peerId = '';
  private deviceName: string;
  private deviceType: 'desktop' | 'mobile';
  private sessionId = '';
  private relayToken = '';
  private remotePeerId = '';
  private remotePeerName = '';
  private channelMode: ChannelMode = 'idle';
  private strictLanOnly = true;
  private serverRelayBytes = 0;

  // Handshake queues preventing early SDP/ICE/ECDH race drops between PC Web & Mobile Web
  private pendingRemoteOffer: { sessionId: string; offer: RTCSessionDescriptionInit } | null = null;
  private pendingRemoteIce: Array<{ sessionId: string; candidate: RTCIceCandidateInit }> = [];
  private remoteDescReady = false;

  // End-to-end encryption for opt-in zero-disk server relay fallback (ECDH P-256 + AES-256-GCM)
  private ecdhKeyPair: CryptoKeyPair | null = null;
  private pendingRemoteJwk: { sessionId: string; jwk: JsonWebKey } | null = null;
  private relayAesKey: CryptoKey | null = null;
  private relayOpen = false;
  private relayEncCounter = 1;
  private rxQueue: Promise<void> = Promise.resolve();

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

  setStrictLanOnly(enabled: boolean): void {
    this.strictLanOnly = enabled;
  }

  isStrictLanOnly(): boolean {
    return this.strictLanOnly;
  }

  /**
   * Explicitly opted-in by the user when two devices are truly on different networks
   * and LAN P2P direct connection is blocked by NAT/AP isolation.
   */
  async allowRelayForCurrentSession(): Promise<void> {
    if (!this.sessionId || !this.relayToken) {
      this.callbacks.onError?.('当前没有可切换的配对会话，请先重新配对');
      return;
    }
    this.strictLanOnly = false;
    await this.activateRelayFallback(true);
  }

  connect(baseOrigin = window.location.origin): void {
    this.manualDisconnect = false;
    this.lastBaseOrigin = baseOrigin;
    this.clearTimers();
    this.teardownSessionTransport(true);
    this.ws?.close();
    this.ws = null;

    const wsOrigin = baseOrigin.replace(/^http/i, 'ws');
    const url = `${wsOrigin}/api/v1/ws/signal?name=${encodeURIComponent(
      this.deviceName
    )}&deviceType=${encodeURIComponent(this.deviceType)}`;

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
    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (!this.manualDisconnect && this.lastBaseOrigin) {
        this.reconnectTimer = window.setTimeout(() => {
          if (!this.manualDisconnect && !this.ws) {
            this.connect(this.lastBaseOrigin);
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
      writeBuffers: new Map(),
      finalNames: new Map(),
      hashers: new Map(),
      chunks: new Map(),
      receivedBytes: new Map(),
      startedAt: new Map(),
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
    this.teardownSessionTransport(true);
    this.sessionId = '';
    this.relayToken = '';
    this.remotePeerId = '';
    this.remotePeerName = '';
    this.serverRelayBytes = 0;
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
    this.dc?.close();
    this.pc?.close();
    this.relayWs?.close();
    this.dc = null;
    this.pc = null;
    this.relayWs = null;
    this.relayAesKey = null;
    this.ecdhKeyPair = null;
    this.relayOpen = false;
    this.remoteDescReady = false;
    this.rxQueue = Promise.resolve();
    if (clearPendingQueues) {
      this.pendingRemoteOffer = null;
      this.pendingRemoteIce = [];
      this.pendingRemoteJwk = null;
    }
    if (this.activeReceive) {
      for (const writer of this.activeReceive.writers.values()) {
        if (writer) {
          void writer.abort().catch(() => {});
        }
      }
      this.activeReceive = null;
    }
  }

  private emitSessionState(connected: boolean): void {
    this.callbacks.onSessionState?.({
      connected,
      peerName: this.remotePeerName,
      channelMode: this.channelMode,
      sessionId: this.sessionId,
      serverRelayBytes: this.serverRelayBytes
    });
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
        // Peer explicitly opted into cross-network encrypted relay
        this.strictLanOnly = false;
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
    initiator: boolean
  ): Promise<void> {
    // Preserve any messages that raced slightly ahead for THIS exact sessionId!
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
    this.serverRelayBytes = 0;
    this.channelMode = 'connecting';
    this.emitSessionState(false);

    // 1. Create RTCPeerConnection SYNCHRONOUSLY before any awaits so early offers/ICE are never dropped!
    if (typeof RTCPeerConnection !== 'undefined') {
      const pc = new RTCPeerConnection({
        iceServers: DOMESTIC_ICE_SERVERS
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

    // 2. Prepare ECDH keypair in parallel for opt-in E2EE cross-network relay (never blocks WebRTC setup)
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
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER_BYTES;

    dc.onopen = () => {
      if (this.iceTimer !== null) {
        window.clearTimeout(this.iceTimer);
        this.iceTimer = null;
      }
      this.channelMode = 'lan_webrtc';
      this.serverRelayBytes = 0;
      this.emitSessionState(true);
    };

    dc.onclose = () => {
      if (this.dc === dc && this.channelMode === 'lan_webrtc') {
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
        void this.enqueueIncomingBinary(new Uint8Array(ev.data));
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
      this.relayOpen = true;
      this.tryMarkRelayEncryptedReady();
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

    rws.onclose = () => {
      if (this.relayWs === rws) {
        this.relayWs = null;
        this.relayOpen = false;
        this.channelMode = 'idle';
        this.emitSessionState(false);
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
      if (!this.relayAesKey) {
        throw new Error('端到端加密尚未完成握手，拒绝明文发送');
      }
      this.relayWs.send(await encryptRelayText(this.relayAesKey, raw));
    }
  }

  private async sendBinaryPayload(frame: Uint8Array): Promise<void> {
    if (this.channelMode === 'lan_webrtc' && this.dc && this.dc.readyState === 'open') {
      if (this.dc.bufferedAmount > HIGH_WATER_BYTES) {
        await new Promise<void>((resolve) => {
          const dc = this.dc!;
          const finish = () => {
            dc.removeEventListener('bufferedamountlow', finish);
            resolve();
          };
          dc.addEventListener('bufferedamountlow', finish, { once: true });
          window.setTimeout(finish, 25);
        });
      }
      // Zero-copy send when frame owns its entire ArrayBuffer (the fast path from encodeChunkFrame)
      if (frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength) {
        this.dc.send(frame.buffer as ArrayBuffer);
      } else {
        this.dc.send(toArrayBuffer(frame));
      }
      return;
    }
    if (this.channelMode === 'relay_encrypted' && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      if (!this.relayAesKey) {
        throw new Error('端到端加密尚未完成握手，拒绝明文转发');
      }
      while (this.relayWs.bufferedAmount > HIGH_WATER_BYTES) {
        await new Promise((r) => window.setTimeout(r, 8));
      }
      const enc = await encryptRelayBinary(this.relayAesKey, frame, this.relayEncCounter++);
      this.serverRelayBytes += enc.byteLength;
      if (enc.byteOffset === 0 && enc.byteLength === enc.buffer.byteLength) {
        this.relayWs.send(enc.buffer as ArrayBuffer);
      } else {
        this.relayWs.send(toArrayBuffer(enc));
      }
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
      let lastUiUpdate = 0;
      const hasher = new StreamingSha256();
      const safeName = sanitizeFileName(file.name);
      let offset = 0;
      let chunkIndex = 0;

      // Batch disk reads in 4 MB slabs to cut browser IPC round-trips by 32x on Gigabit LAN
      while (offset < file.size && !entry.cancelled) {
        const batchEnd = Math.min(offset + DISK_READ_BATCH_BYTES, file.size);
        const batchBytes = new Uint8Array(await file.slice(offset, batchEnd).arrayBuffer());
        hasher.update(batchBytes);

        let localOff = 0;
        while (localOff < batchBytes.byteLength && !entry.cancelled) {
          const nextLocal = Math.min(localOff + DEFAULT_CHUNK_SIZE, batchBytes.byteLength);
          const sliceBytes = batchBytes.subarray(localOff, nextLocal);
          const frame = encodeChunkFrame(tHash, fileId, chunkIndex++, sliceBytes);
          await this.sendBinaryPayload(frame);
          offset += sliceBytes.byteLength;
          localOff = nextLocal;

          const now = performance.now();
          if (now - lastUiUpdate >= PROGRESS_THROTTLE_MS || offset >= file.size) {
            lastUiUpdate = now;
            const elapsedSec = Math.max(0.05, (now - startTime) / 1000);
            this.callbacks.onProgress?.({
              transferId,
              fileId,
              fileName: safeName,
              direction: 'send',
              transferredBytes: offset,
              totalBytes: file.size,
              bytesPerSec: Math.round(offset / elapsedSec),
              status: 'active'
            });
          }
        }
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

      const sha = hasher.hex();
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
      this.emitSessionState(true);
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
    if (buf.parts.length === 1) {
      await writer.write(toArrayBuffer(buf.parts[0]));
    } else {
      const merged = new Uint8Array(buf.bytes);
      let off = 0;
      for (const p of buf.parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
      await writer.write(merged.buffer);
    }
    buf.parts = [];
    buf.bytes = 0;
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
      rx.hashers.set(frame.fileId, new StreamingSha256());
      if (rx.targetDir) {
        try {
          const finalName = await this.pickUniqueTargetName(rx.targetDir, item.name, rx.usedNames);
          rx.finalNames.set(frame.fileId, finalName);
          const fh = await rx.targetDir.getFileHandle(finalName, { create: true });
          const writer = await fh.createWritable();
          rx.writers.set(frame.fileId, writer);
          rx.writeBuffers.set(frame.fileId, { parts: [], bytes: 0 });
        } catch {
          rx.writers.set(frame.fileId, null);
        }
      } else {
        const finalName = resolveUniqueFileName(item.name, rx.usedNames);
        rx.usedNames.add(finalName);
        rx.finalNames.set(frame.fileId, finalName);
      }
    }

    const writer = rx.writers.get(frame.fileId);
    const payload = frame.payload;
    rx.hashers.get(frame.fileId)?.update(payload);

    if (writer) {
      const buf = rx.writeBuffers.get(frame.fileId)!;
      buf.parts.push(payload);
      buf.bytes += payload.byteLength;
      if (buf.bytes >= DISK_WRITE_BATCH_BYTES) {
        await this.flushWriteBuffer(rx, frame.fileId, writer);
      }
    } else {
      const list = rx.chunks.get(frame.fileId) || [];
      list.push(payload);
      rx.chunks.set(frame.fileId, list);
    }

    const prev = rx.receivedBytes.get(frame.fileId) || 0;
    const next = prev + payload.byteLength;
    rx.receivedBytes.set(frame.fileId, next);

    const now = performance.now();
    const lastUi = rx.lastUiUpdateAt.get(frame.fileId) || 0;
    if (now - lastUi >= PROGRESS_THROTTLE_MS || next >= item.size) {
      rx.lastUiUpdateAt.set(frame.fileId, now);
      const displayName = rx.finalNames.get(frame.fileId) || sanitizeFileName(item.name);
      const elapsedSec = Math.max(0.05, (now - (rx.startedAt.get(frame.fileId) || now)) / 1000);
      this.callbacks.onProgress?.({
        transferId: rx.transferId,
        fileId: frame.fileId,
        fileName: displayName,
        direction: 'receive',
        transferredBytes: next,
        totalBytes: item.size,
        bytesPerSec: Math.round(next / elapsedSec),
        status: 'active'
      });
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

    const finalName = rx.finalNames.get(fileId) || resolveUniqueFileName(item.name, rx.usedNames);
    rx.usedNames.add(finalName);
    const hasher = rx.hashers.get(fileId) || new StreamingSha256();
    const actualSha = hasher.hex();
    const verified = !expectedSha || actualSha.toLowerCase() === expectedSha.toLowerCase();

    const writer = rx.writers.get(fileId);
    let savedToDirectory = false;
    if (writer) {
      if (verified) {
        await this.flushWriteBuffer(rx, fileId, writer);
        await writer.close();
        savedToDirectory = true;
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
    rx.writeBuffers.delete(fileId);

    const totalReceived = rx.receivedBytes.get(fileId) || 0;
    let blobUrl: string | undefined;
    if (!savedToDirectory && verified) {
      const parts = rx.chunks.get(fileId) || [];
      const blob = new Blob(
        parts.map((p) => toArrayBuffer(p)),
        { type: item.mime || 'application/octet-stream' }
      );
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
    rx.writers.delete(fileId);
    rx.hashers.delete(fileId);

    await this.sendAppControl({
      type: 'FILE_ACK',
      transferId,
      fileId,
      verified
    });

    this.callbacks.onProgress?.({
      transferId,
      fileId,
      fileName: finalName,
      direction: 'receive',
      transferredBytes: totalReceived,
      totalBytes: item.size,
      bytesPerSec: 0,
      status: verified ? 'done' : 'error',
      sha256: actualSha,
      verified,
      error: verified ? undefined : '文件完整性校验未通过，已自动丢弃损坏文件'
    });

    this.callbacks.onFileReceived?.({
      id: `${transferId}_${fileId}`,
      transferId,
      fileId,
      name: finalName,
      size: totalReceived,
      mime: item.mime || 'application/octet-stream',
      sha256: actualSha,
      verified,
      savedToDirectory,
      blobUrl,
      receivedAt: Date.now()
    });
    this.emitSessionState(true);
  }
}
