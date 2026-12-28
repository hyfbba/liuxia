import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  api,
  type AnnouncementInfo,
  type DashboardData,
  type LiveEventInfo,
  type OnlineDeviceInfo,
  type OnlineSummaryInfo
} from '../../api/client';

export interface LiveTicks {
  all: number;
  dashboard: number;
  devices: number;
  analytics: number;
  crashes: number;
  feedback: number;
  announcements: number;
  releases: number;
  resources: number;
  cloud: number;
  security: number;
  ops: number;
}

const INITIAL_TICKS: LiveTicks = {
  all: 0,
  dashboard: 0,
  devices: 0,
  analytics: 0,
  crashes: 0,
  feedback: 0,
  announcements: 0,
  releases: 0,
  resources: 0,
  cloud: 0,
  security: 0,
  ops: 0
};

const EMPTY_ONLINE_SUMMARY: OnlineSummaryInfo = {
  totalOnline: 0,
  androidOnline: 0,
  desktopOnline: 0,
  mobileOnline: 0,
  signalOnline: 0,
  pairedCount: 0
};

export interface AdminLiveContextValue {
  connected: boolean;
  paused: boolean;
  togglePaused: () => void;
  lastSyncAt: number;
  syncing: boolean;
  events: LiveEventInfo[];
  dashboard: DashboardData | null;
  onlineDevices: OnlineDeviceInfo[];
  onlineSummary: OnlineSummaryInfo;
  recentAnnouncements: AnnouncementInfo[];
  ticks: LiveTicks;
  refreshNow: () => void;
}

const AdminLiveContext = createContext<AdminLiveContextValue>({
  connected: false,
  paused: false,
  togglePaused: () => {},
  lastSyncAt: 0,
  syncing: false,
  events: [],
  dashboard: null,
  onlineDevices: [],
  onlineSummary: EMPTY_ONLINE_SUMMARY,
  recentAnnouncements: [],
  ticks: INITIAL_TICKS,
  refreshNow: () => {}
});

export function useAdminLive(): AdminLiveContextValue {
  return useContext(AdminLiveContext);
}

export function AdminLiveProvider({
  enabled,
  onAuthExpired,
  children
}: {
  enabled: boolean;
  onAuthExpired?: () => void;
  children: ReactNode;
}) {
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number>(() => Date.now());
  const [syncing, setSyncing] = useState(false);
  const [events, setEvents] = useState<LiveEventInfo[]>([]);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [onlineDevices, setOnlineDevices] = useState<OnlineDeviceInfo[]>([]);
  const [onlineSummary, setOnlineSummary] = useState<OnlineSummaryInfo>(EMPTY_ONLINE_SUMMARY);
  const [recentAnnouncements, setRecentAnnouncements] = useState<AnnouncementInfo[]>([]);
  const [ticks, setTicks] = useState<LiveTicks>(INITIAL_TICKS);

  const pausedRef = useRef(false);
  const onAuthExpiredRef = useRef(onAuthExpired);
  onAuthExpiredRef.current = onAuthExpired;

  const pendingKindsRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);
  const pollCounterRef = useRef(0);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const pullSharedSnapshot = useCallback(async (includeAnnouncements = false) => {
    setSyncing(true);
    try {
      const [dashRes, annRes] = await Promise.allSettled([
        api.adminDashboard(),
        includeAnnouncements ? api.adminListAnnouncements() : Promise.resolve(null)
      ]);
      if (dashRes.status === 'fulfilled') {
        const d = dashRes.value;
        setDashboard(d);
        if (Array.isArray(d.onlineDevices)) {
          setOnlineDevices(d.onlineDevices);
        }
        if (d.onlineSummary) {
          setOnlineSummary(d.onlineSummary);
        }
        setLastSyncAt(Date.now());
      }
      if (annRes.status === 'fulfilled' && annRes.value) {
        setRecentAnnouncements(annRes.value.announcements || []);
      }
    } finally {
      setSyncing(false);
    }
  }, []);

  const flushPendingTicks = useCallback(() => {
    debounceTimerRef.current = null;
    const kinds = Array.from(pendingKindsRef.current);
    pendingKindsRef.current.clear();
    if (kinds.length === 0) return;

    const has = (k: string) => kinds.includes(k);
    const needDash =
      has('presence') || has('signal') || has('relay') || has('visit') || has('download') || has('diagnostic') || has('feedback') || has('admin');

    setTicks((prev) => ({
      all: prev.all + 1,
      dashboard: prev.dashboard + (needDash ? 1 : 0),
      devices: prev.devices + (has('presence') || has('signal') || has('relay') ? 1 : 0),
      analytics: prev.analytics + (has('visit') || has('download') || has('signal') || has('relay') || has('presence') || has('admin') ? 1 : 0),
      crashes: prev.crashes + (has('diagnostic') || has('admin') ? 1 : 0),
      feedback: prev.feedback + (has('feedback') || has('admin') ? 1 : 0),
      announcements: prev.announcements + (has('admin') ? 1 : 0),
      releases: prev.releases + (has('download') || has('admin') ? 1 : 0),
      resources: prev.resources + (has('download') || has('admin') ? 1 : 0),
      cloud: prev.cloud + (has('admin') ? 1 : 0),
      security: prev.security + (has('admin') ? 1 : 0),
      ops: prev.ops + (has('admin') || has('diagnostic') || has('feedback') ? 1 : 0)
    }));

    if (needDash) {
      void pullSharedSnapshot(has('admin'));
    }
  }, [pullSharedSnapshot]);

  const scheduleKindBump = useCallback(
    (kind: string) => {
      pendingKindsRef.current.add(kind || 'admin');
      if (debounceTimerRef.current === null) {
        debounceTimerRef.current = window.setTimeout(flushPendingTicks, 80);
      }
    },
    [flushPendingTicks]
  );

  const refreshNow = useCallback(() => {
    setTicks((prev) => ({
      all: prev.all + 1,
      dashboard: prev.dashboard + 1,
      devices: prev.devices + 1,
      analytics: prev.analytics + 1,
      crashes: prev.crashes + 1,
      feedback: prev.feedback + 1,
      announcements: prev.announcements + 1,
      releases: prev.releases + 1,
      resources: prev.resources + 1,
      cloud: prev.cloud + 1,
      security: prev.security + 1,
      ops: prev.ops + 1
    }));
    void pullSharedSnapshot(true);
    void api
      .adminRecentEvents()
      .then((res) => setEvents((res.events || []).slice().reverse().slice(0, 80)))
      .catch(() => {});
  }, [pullSharedSnapshot]);

  const togglePaused = useCallback(() => {
    setPaused((prev) => {
      const next = !prev;
      if (!next) {
        // Resuming after pause immediately catches up missed events & panel data
        window.setTimeout(() => refreshNow(), 20);
      }
      return next;
    });
  }, [refreshNow]);

  // Initial load + visibility-aware silent heartbeat fallback (zero flicker, pauses when tab hidden)
  useEffect(() => {
    if (!enabled) return;
    void pullSharedSnapshot(true);

    const timer = window.setInterval(() => {
      if (pausedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pollCounterRef.current += 1;
      void pullSharedSnapshot(pollCounterRef.current % 3 === 0);
      if (pollCounterRef.current % 2 === 0) {
        // Every ~16s silently refresh analytics/crashes/releases/devices too so async GeoIP & counters stay fresh
        setTicks((prev) => ({
          ...prev,
          all: prev.all + 1,
          devices: prev.devices + 1,
          analytics: prev.analytics + 1,
          crashes: prev.crashes + 1,
          feedback: prev.feedback + 1,
          releases: prev.releases + 1,
          resources: prev.resources + 1,
          security: prev.security + 1,
          ops: prev.ops + 1
        }));
      }
    }, 8000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !pausedRef.current) {
        refreshNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [enabled, pullSharedSnapshot, refreshNow]);

  // Single app-wide persistent SSE subscription with direct presence_sync & data_invalidate push
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    let disposed = false;
    let authCheckPending = false;
    let hadErrorBefore = false;
    const es = new EventSource('/api/v1/admin/events/stream', { withCredentials: true });

    es.onopen = () => {
      if (disposed) return;
      setConnected(true);
      if (hadErrorBefore) {
        hadErrorBefore = false;
        void pullSharedSnapshot(true);
      }
    };

    es.onerror = () => {
      if (disposed) return;
      hadErrorBefore = true;
      setConnected(false);
      // Verify whether SSE broke due to expired session (401) rather than transient network hiccup
      if (!authCheckPending) {
        authCheckPending = true;
        api
          .adminMe()
          .catch(() => {
            if (!disposed) {
              es.close();
              onAuthExpiredRef.current?.();
            }
          })
          .finally(() => {
            window.setTimeout(() => {
              authCheckPending = false;
            }, 5000);
          });
      }
    };

    es.addEventListener('snapshot', (ev) => {
      if (disposed || pausedRef.current) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { events?: LiveEventInfo[] };
        if (Array.isArray(parsed.events)) {
          setEvents(parsed.events.slice().reverse().slice(0, 80));
          setLastSyncAt(Date.now());
        }
      } catch {
        // ignore malformed frame
      }
    });

    // Sub-second direct push of authoritative online device list & summary (0 extra HTTP round-trips!)
    es.addEventListener('presence_sync', (ev) => {
      if (disposed || pausedRef.current) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          summary?: OnlineSummaryInfo;
          devices?: OnlineDeviceInfo[];
        };
        const nextDevices = Array.isArray(parsed.devices) ? parsed.devices : [];
        const nextSummary = parsed.summary || EMPTY_ONLINE_SUMMARY;
        setOnlineDevices(nextDevices);
        setOnlineSummary(nextSummary);
        setDashboard((prev) =>
          prev
            ? {
                ...prev,
                onlineDevices: nextDevices,
                onlineSummary: nextSummary
              }
            : prev
        );
        setLastSyncAt(Date.now());
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener('data_invalidate', (ev) => {
      if (disposed || pausedRef.current) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { scopes?: string[] };
        for (const s of parsed.scopes || ['admin']) {
          scheduleKindBump(s === 'announcements' || s === 'releases' ? 'admin' : s);
        }
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener('activity', (ev) => {
      if (disposed || pausedRef.current) return;
      try {
        const item = JSON.parse((ev as MessageEvent).data) as LiveEventInfo;
        setEvents((prev) => [item, ...prev.filter((p) => p.id !== item.id)].slice(0, 80));
        setLastSyncAt(Date.now());
        scheduleKindBump(item.kind || 'admin');
      } catch {
        // ignore malformed frame
      }
    });

    return () => {
      disposed = true;
      es.close();
      setConnected(false);
    };
  }, [enabled, pullSharedSnapshot, scheduleKindBump]);

  const value = useMemo<AdminLiveContextValue>(
    () => ({
      connected,
      paused,
      togglePaused,
      lastSyncAt,
      syncing,
      events,
      dashboard,
      onlineDevices,
      onlineSummary,
      recentAnnouncements,
      ticks,
      refreshNow
    }),
    [
      connected,
      paused,
      togglePaused,
      lastSyncAt,
      syncing,
      events,
      dashboard,
      onlineDevices,
      onlineSummary,
      recentAnnouncements,
      ticks,
      refreshNow
    ]
  );

  return <AdminLiveContext.Provider value={value}>{children}</AdminLiveContext.Provider>;
}
