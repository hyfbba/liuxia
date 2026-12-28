/**
 * 100% browser-local persistence for trusted LAN peers and transfer history.
 * Zero user history ever touches the server (strict zero-disk architecture).
 */

export interface TrustedPeerRecord {
  clientKey: string;
  name: string;
  deviceType: string;
  lastPairedAt: number;
}

export interface PersistedTransferRecord {
  id: string;
  name: string;
  size: number;
  direction: 'send' | 'receive';
  peerName: string;
  verified: boolean;
  timestamp: number;
}

const TRUSTED_KEY = 'liuxia_trusted_peers_v1';
const AUTO_ACCEPT_KEY = 'liuxia_auto_accept_trusted_v1';
const HISTORY_KEY = 'liuxia_transfer_history_v1';
const MAX_HISTORY_ITEMS = 100;

export function getTrustedPeers(): TrustedPeerRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TRUSTED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isTrustedPeer(clientKey?: string): boolean {
  if (!clientKey) return false;
  return getTrustedPeers().some((p) => p.clientKey === clientKey);
}

export function trustPeer(clientKey: string, name: string, deviceType = 'android'): TrustedPeerRecord[] {
  if (!clientKey || typeof window === 'undefined') return getTrustedPeers();
  const next: TrustedPeerRecord[] = [
    { clientKey, name: name || '常用设备', deviceType, lastPairedAt: Date.now() },
    ...getTrustedPeers().filter((p) => p.clientKey !== clientKey)
  ].slice(0, 24);
  try {
    window.localStorage.setItem(TRUSTED_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function untrustPeer(clientKey: string): TrustedPeerRecord[] {
  const next = getTrustedPeers().filter((p) => p.clientKey !== clientKey);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TRUSTED_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function getAutoAcceptTrusted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(AUTO_ACCEPT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAutoAcceptTrusted(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_ACCEPT_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function getTransferHistory(): PersistedTransferRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendTransferHistory(entry: PersistedTransferRecord): PersistedTransferRecord[] {
  const prev = getTransferHistory();
  const next = [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, MAX_HISTORY_ITEMS);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function removeTransferHistory(id: string): PersistedTransferRecord[] {
  const next = getTransferHistory().filter((item) => item.id !== id);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function clearTransferHistory(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
}
