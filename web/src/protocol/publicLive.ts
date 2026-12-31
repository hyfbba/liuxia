import type { AnnouncementInfo, DeviceCommandInfo, ReleaseInfo } from '../api/client';
import {
  collectBrowserContext,
  detectFriendlyDeviceLabel,
  getOrCreateVisitorId
} from './telemetryBeacon';

const LEVEL_WEIGHT: Record<string, number> = {
  urgent: 0,
  warning: 1,
  info: 2
};

export function announcementSignature(ann: Pick<AnnouncementInfo, 'id' | 'title' | 'content' | 'level' | 'updatedAt'>): string {
  const stamp = (ann.updatedAt || '').trim() || `${ann.title}|${ann.content}|${ann.level}`;
  return `${ann.id}:${stamp}`;
}

export function sortAnnouncementsByPriority(list: AnnouncementInfo[]): AnnouncementInfo[] {
  return [...list].sort((a, b) => {
    const wa = LEVEL_WEIGHT[a.level] ?? 2;
    const wb = LEVEL_WEIGHT[b.level] ?? 2;
    if (wa !== wb) return wa - wb;
    const ta = a.updatedAt || a.createdAt || '';
    const tb = b.updatedAt || b.createdAt || '';
    if (ta !== tb) return tb.localeCompare(ta);
    return b.id - a.id;
  });
}

export function detectNewlyArrivedAnnouncement(
  incoming: AnnouncementInfo[],
  seenSignatures: Set<string>
): AnnouncementInfo | null {
  if (!incoming.length) return null;
  const sorted = sortAnnouncementsByPriority(incoming);
  for (const ann of sorted) {
    if (!seenSignatures.has(announcementSignature(ann))) {
      return ann;
    }
  }
  return null;
}

export interface PublicLiveCallbacks {
  initialView: string;
  onInit: (payload: {
    announcements: AnnouncementInfo[];
    latestRelease: ReleaseInfo | null;
  }) => void;
  onAnnouncements: (announcements: AnnouncementInfo[]) => void;
  onRelease: (release: ReleaseInfo | null) => void;
  onRemoteCommand: (cmd: DeviceCommandInfo) => void;
  onBlocked?: () => void;
}

/**
 * Opens a single lightweight EventSource to `/api/v1/public/stream` for non-admin pages.
 * Delivers sub-second announcements, latest release changes, and admin notices while letting
 * the Go server detect tab close immediately (zero ghost online sessions).
 */
export function openPublicLiveStream(cb: PublicLiveCallbacks): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  const ctx = collectBrowserContext();
  const params = new URLSearchParams();
  params.set('deviceId', ctx.visitorId || getOrCreateVisitorId());
  params.set('deviceName', detectFriendlyDeviceLabel());
  params.set('clientType', ctx.clientType || 'desktop');
  params.set('currentView', cb.initialView || '官网首页');
  if (ctx.screenRes) params.set('screenRes', ctx.screenRes);
  if (ctx.hardwareSpec) params.set('hardwareSpec', ctx.hardwareSpec);
  if (ctx.networkType) params.set('networkType', ctx.networkType);

  let disposed = false;
  let blockedByServer = false;
  let es: EventSource | null = null;
  let reconnectTimer: number | null = null;
  let backoffMs = 1500;

  const stopForBlock = () => {
    blockedByServer = true;
    disposed = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (es) {
      es.close();
      es = null;
    }
    cb.onBlocked?.();
  };

  const connect = () => {
    if (disposed || blockedByServer) return;
    const url = `/api/v1/public/stream?${params.toString()}`;
    const source = new EventSource(url);
    es = source;

    source.onopen = () => {
      backoffMs = 1500;
    };

    source.addEventListener('blocked', () => {
      stopForBlock();
      // Navigate fresh to render the authoritative server HTTP 403 restriction page
      try {
        window.location.reload();
      } catch {
        // ignore in non-browser tests
      }
    });

    source.addEventListener('init', (ev) => {
      if (disposed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          announcements?: AnnouncementInfo[];
          latestRelease?: ReleaseInfo | null;
        };
        cb.onInit({
          announcements: sortAnnouncementsByPriority(data.announcements || []),
          latestRelease: data.latestRelease ?? null
        });
      } catch {
        // ignore malformed frame
      }
    });

    source.addEventListener('announcements', (ev) => {
      if (disposed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { announcements?: AnnouncementInfo[] };
        cb.onAnnouncements(sortAnnouncementsByPriority(data.announcements || []));
      } catch {
        // ignore malformed frame
      }
    });

    source.addEventListener('release', (ev) => {
      if (disposed) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { release?: ReleaseInfo | null };
        cb.onRelease(data.release ?? null);
      } catch {
        // ignore malformed frame
      }
    });

    source.addEventListener('remote_command', (ev) => {
      if (disposed) return;
      try {
        const cmd = JSON.parse((ev as MessageEvent).data) as DeviceCommandInfo;
        if (cmd && cmd.type) {
          cb.onRemoteCommand(cmd);
        }
      } catch {
        // ignore malformed frame
      }
    });

    source.onerror = () => {
      if (disposed || blockedByServer) return;
      source.close();
      if (es === source) es = null;
      if (reconnectTimer === null) {
        const wait = backoffMs;
        backoffMs = Math.min(backoffMs * 2, 15000);
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          if (disposed || blockedByServer) return;
          // Probe once to avoid infinite EventSource retry storms when this IP is 403-blocked
          fetch('/api/v1/client/announcements?platform=web', { cache: 'no-store' })
            .then((res) => {
              if (res.status === 403) {
                stopForBlock();
                try {
                  window.location.reload();
                } catch {
                  // ignore in non-browser tests
                }
                return;
              }
              connect();
            })
            .catch(() => {
              connect();
            });
        }, wait);
      }
    };
  };

  connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (es) {
      es.close();
      es = null;
    }
  };
}
