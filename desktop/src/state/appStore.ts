import type { ColorMode, ThemePresetKey } from '../theme/themeTokens';

export type NavTab = 'transfer' | 'clipboard' | 'vault' | 'settings';
export type ConflictPolicy = 'rename' | 'ask';

export interface AppConfig {
  deviceName: string;
  saveDir: string;
  themePreset: ThemePresetKey;
  customAccentHex: string;
  colorMode: ColorMode;
  micaEnabled: boolean;
  writeBufferMb: number;
  conflictPolicy: ConflictPolicy;
  closeToTray: boolean;
  miniWindowEnabled: boolean;
  autostart: boolean;
  clipboardAutoSync: boolean;
}

export interface DiscoveredPeer {
  deviceId: string;
  name: string;
  platform: string;
  tcpPort: number;
  certFp16: string;
  lanIps: string[];
  caps: string[];
  lastSeenMs: number;
}

export interface TrustedPeer {
  deviceId: string;
  displayName: string;
  platform: string;
  certSha256: string;
  autoAccept: boolean;
  syncClipboard: boolean;
  lastSeenMs: number;
}

export interface ActiveSessionSummary {
  mode: 'none' | 'lan_v2' | 'legacy_http' | string;
  peerDeviceId?: string | null;
  peerName?: string | null;
  peerPlatform?: string | null;
  address?: string | null;
  rttMs?: number | null;
  trusted: boolean;
}

export interface TransferProgress {
  transferId: string;
  fileName: string;
  direction: 'send' | 'receive' | string;
  bytesDone: number;
  totalBytes: number;
  speedBps: number;
  etaSecs: number;
  status: string;
  error?: string | null;
  savedPath?: string | null;
}

export interface IncomingOfferEvent {
  transferId: string;
  peerDeviceId: string;
  peerName: string;
  rootName: string;
  fileCount: number;
  totalBytes: number;
}

export interface SasPromptEvent {
  deviceId: string;
  peerName: string;
  sas6: string;
}

export interface ClipEntry {
  id: string;
  sender: string;
  text: string;
  tsMs: number;
  isLocal: boolean;
}

export interface LegacyFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  sizeLabel: string;
}

export interface LocalQrInfo {
  qrUri: string;
  pin: string;
  ips: string[];
  tcpPort: number;
  certFp16: string;
}

export interface LanNic {
  name: string;
  description: string;
  ip: string;
  netmask: string;
  broadcast: string;
  linkSpeedMbps: number;
  kind: string;
}

export interface FirewallStatus {
  profile: string;
  ruleInstalled: boolean;
  detail: string;
}

export interface LanDiagnosticsReport {
  nics: LanNic[];
  tcpPort: number;
  udpPort: number;
  firewall: FirewallStatus;
  tips: string[];
}

export interface OrphanPart {
  path: string;
  sizeBytes: number;
  ageDays: number;
}

export interface SpeedtestSummary {
  mbps: number;
  mbPerSec: number;
  elapsedMs: number;
  mode: string;
}

export interface ReleaseCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  summary: string;
}

export interface VaultEncryptResult {
  outputPath: string;
  bytesWritten: number;
}

export interface VaultDecryptResult {
  outputPath: string;
  meta: { fileName: string; mimeType: string; originalSize: number };
}

export interface Sha256Result {
  sha256: string;
  fileSize: number;
  elapsedMs: number;
}

export interface VaultProgressEvent {
  operation: string;
  doneBytes: number;
  totalBytes: number;
}

export interface BootstrapState {
  config: AppConfig;
  deviceId: string;
  certFp16: string;
  tcpPort: number;
  portableMode: boolean;
  dataDir: string;
  peers: DiscoveredPeer[];
  trustedPeers: TrustedPeer[];
  activeSession: ActiveSessionSummary;
  transfers: TransferProgress[];
  clipboard: ClipEntry[];
  pendingOffers?: IncomingOfferEvent[];
  pendingSas?: SasPromptEvent[];
  memoryMb: number;
  appVersion: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(`当前处于纯浏览器预览模式，命令 ${cmd} 仅在桌面客户端可用`);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function tauriListen<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<T>(event, (ev) => handler(ev.payload));
}

export function isMiniRoute(hash: string, pathname: string): boolean {
  return hash.startsWith('#/mini') || pathname === '/mini';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const digits = idx === 0 ? 0 : idx >= 3 ? 2 : 1;
  return `${val.toFixed(digits)} ${units[idx]}`;
}

export function formatSpeedBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0.0 MB/s';
  const mbs = bps / (1024 * 1024);
  if (mbs >= 1) return `${mbs.toFixed(1)} MB/s`;
  const kbs = bps / 1024;
  return `${kbs.toFixed(0)} KB/s`;
}

export function formatEta(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '即将完成';
  if (secs < 60) return `约 ${Math.ceil(secs)} 秒`;
  const mins = Math.floor(secs / 60);
  const rem = Math.floor(secs % 60);
  return rem > 0 ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

export function upsertTransferItem(
  list: TransferProgress[],
  next: TransferProgress
): TransferProgress[] {
  const rest = list.filter((item) => item.transferId !== next.transferId);
  return [next, ...rest].slice(0, 32);
}

export const FALLBACK_BOOTSTRAP: BootstrapState = {
  config: {
    deviceName: '本机电脑',
    saveDir: 'C:\\Users\\Downloads\\流匣接收',
    themePreset: 'obsidian',
    customAccentHex: '#1A5D47',
    colorMode: 'system',
    micaEnabled: true,
    writeBufferMb: 4,
    conflictPolicy: 'rename',
    closeToTray: true,
    miniWindowEnabled: false,
    autostart: false,
    clipboardAutoSync: false,
  },
  deviceId: 'preview-local',
  certFp16: '0000000000000000',
  tcpPort: 45881,
  portableMode: false,
  dataDir: '',
  peers: [],
  trustedPeers: [],
  activeSession: { mode: 'none', trusted: false },
  transfers: [],
  clipboard: [],
  memoryMb: 11.4,
  appVersion: '1.0.0',
};
