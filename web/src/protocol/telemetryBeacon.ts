import { api, type DeviceCommandInfo, type PingVisitPayload } from '../api/client';

interface NavigatorWithExtras extends Navigator {
  deviceMemory?: number;
  connection?: {
    effectiveType?: string;
    type?: string;
    downlink?: number;
  };
}

const VISITOR_STORAGE_KEY = 'liuxia_visitor_uid_v1';

export function getOrCreateVisitorId(): string {
  if (typeof window === 'undefined') return '';
  try {
    const existing = window.localStorage.getItem(VISITOR_STORAGE_KEY);
    if (existing && existing.length >= 10) return existing;
    const fresh =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
        : `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(VISITOR_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return '';
  }
}

export function detectFriendlyDeviceLabel(): string {
  if (typeof navigator === 'undefined') return '网页终端';
  const ua = navigator.userAgent || '';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Android/i.test(ua)
      ? 'Android'
      : /Linux/i.test(ua)
        ? 'Linux'
        : /Macintosh|Mac OS/i.test(ua)
          ? 'macOS'
          : '桌面端';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : '浏览器';
  return `${os} · ${browser}`;
}

export function collectBrowserContext(): Omit<PingVisitPayload, 'path' | 'eventType' | 'actionDetail' | 'dwellSec'> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {};
  }
  const nav = navigator as NavigatorWithExtras;
  const screenW = window.screen?.width || window.innerWidth || 0;
  const screenH = window.screen?.height || window.innerHeight || 0;
  const dpr = window.devicePixelRatio ? Math.round(window.devicePixelRatio * 10) / 10 : 1;
  const screenRes = screenW > 0 && screenH > 0 ? `${screenW}×${screenH}${dpr > 1 ? ` (${dpr}倍)` : ''}` : '';

  let timezone = '';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    timezone = '';
  }

  const cores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 ? `${nav.hardwareConcurrency} 核` : '';
  const mem = typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 ? `${nav.deviceMemory}G 内存` : '';
  const hardwareSpec = [cores, mem].filter(Boolean).join(' · ');

  const conn = nav.connection;
  const netRaw = conn?.type && conn.type !== 'unknown' ? conn.type : conn?.effectiveType || '';
  const isMobile = /Android|Mobile/i.test(nav.userAgent || '');

  return {
    visitorId: getOrCreateVisitorId(),
    clientType: isMobile ? 'mobile' : 'desktop',
    referrer: typeof document !== 'undefined' ? document.referrer || '' : '',
    screenRes,
    language: nav.language || '',
    timezone,
    networkType: netRaw,
    hardwareSpec
  };
}

export function sendVisitBeacon(
  path: string,
  eventType: PingVisitPayload['eventType'] = 'web_visit',
  actionDetail?: string
): void {
  if (typeof window === 'undefined') return;
  const ctx = collectBrowserContext();
  void api.pingVisit({
    ...ctx,
    path,
    eventType,
    actionDetail
  });
}

export function sendDwellBeacon(path: string, dwellSec: number): void {
  if (typeof window === 'undefined' || dwellSec < 2) return;
  const payload: PingVisitPayload = {
    path,
    eventType: 'page_dwell',
    visitorId: getOrCreateVisitorId(),
    dwellSec: Math.min(7200, Math.round(dwellSec))
  };
  const body = JSON.stringify(payload);
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/v1/public/ping', blob)) {
        return;
      }
    } catch {
      // fallback to fetch keepalive below
    }
  }
  void api.pingVisit(payload);
}

export function sendPresenceHeartbeat(
  currentView: string,
  status: 'online' | 'background' | 'offline' = 'online',
  onCommands?: (cmds: DeviceCommandInfo[]) => void
): void {
  if (typeof window === 'undefined') return;
  const ctx = collectBrowserContext();
  const payload = {
    deviceId: ctx.visitorId || getOrCreateVisitorId(),
    deviceName: detectFriendlyDeviceLabel(),
    status,
    clientType: ctx.clientType || 'desktop',
    screenRes: ctx.screenRes,
    hardwareSpec: ctx.hardwareSpec,
    networkType: ctx.networkType,
    currentView
  };
  if (status === 'offline' && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      if (navigator.sendBeacon('/api/v1/public/presence', blob)) {
        return;
      }
    } catch {
      // fall through to keepalive fetch
    }
  }
  void api.sendPresence(payload).then((res) => {
    if (res?.commands && res.commands.length > 0 && onCommands) {
      onCommands(res.commands);
    }
  });
}
