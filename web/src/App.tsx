import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, type AnnouncementInfo, type ReleaseInfo } from './api/client';
import { Navbar, type RoutePath } from './components/Navbar';
import { EditorialFooter } from './components/EditorialFooter';
import { WeChatGuideOverlay } from './components/WeChatGuideOverlay';
import { AnnouncementCenter, type LiveToastPayload } from './components/AnnouncementCenter';
import { detectCurrentInAppBrowser } from './protocol/ua';
import { sendDwellBeacon, sendPresenceHeartbeat, sendVisitBeacon } from './protocol/telemetryBeacon';
import {
  announcementSignature,
  detectNewlyArrivedAnnouncement,
  openPublicLiveStream,
  sortAnnouncementsByPriority
} from './protocol/publicLive';
import { HomePage } from './pages/HomePage';
import { TransferPage } from './pages/TransferPage';
import { FeedbackModal } from './components/FeedbackModal';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const AdminLayout = lazy(() =>
  import('./pages/admin/AdminLayout').then((m) => ({ default: m.AdminLayout }))
);

function normalizeRoute(pathname: string): RoutePath {
  if (pathname.startsWith('/transfer')) return '/transfer';
  if (pathname.startsWith('/admin')) return '/admin';
  return '/';
}

export function App() {
  const [route, setRoute] = useState<RoutePath>(() => normalizeRoute(window.location.pathname));
  const [search, setSearch] = useState<string>(() => window.location.search || '');
  const [navTick, setNavTick] = useState(0);
  const [latestRelease, setLatestRelease] = useState<ReleaseInfo | null>(null);
  const [announcements, setAnnouncements] = useState<AnnouncementInfo[]>([]);
  const [dismissedAnnSigs, setDismissedAnnSigs] = useState<string[]>(() => {
    try {
      const raw = window.sessionStorage.getItem('liuxia_dismissed_ann_sigs_v2');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [annModalOpen, setAnnModalOpen] = useState(false);
  const [liveToast, setLiveToast] = useState<LiveToastPayload | null>(null);
  const [releaseChecked, setReleaseChecked] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [wechatGuideUrl, setWechatGuideUrl] = useState<string | null>(null);
  const [autoDownloadHandled, setAutoDownloadHandled] = useState(false);
  const inAppKind = detectCurrentInAppBrowser();
  const routeEnteredAtRef = useRef<number>(Date.now());
  const seenAnnSigsRef = useRef<Set<string>>(new Set());
  const initializedAnnRef = useRef(false);

  // Standard cross-browser PWA install prompt capture (Windows Edge/Chrome & Android)
  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
    } finally {
      setInstallPrompt(null);
    }
  };

  useEffect(() => {
    const onPop = () => {
      setRoute(normalizeRoute(window.location.pathname));
      setSearch(window.location.search || '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const applyAnnouncementsSnapshot = useCallback((incoming: AnnouncementInfo[], isLivePush: boolean) => {
    const sorted = sortAnnouncementsByPriority(incoming);
    if (isLivePush && initializedAnnRef.current) {
      const arrived = detectNewlyArrivedAnnouncement(sorted, seenAnnSigsRef.current);
      if (arrived) {
        setLiveToast({
          id: `ann_${arrived.id}_${arrived.updatedAt || Date.now()}`,
          kind: 'announcement',
          level: arrived.level,
          title: arrived.title,
          body: arrived.content,
          announcementId: arrived.id
        });
      }
    }
    seenAnnSigsRef.current = new Set(sorted.map(announcementSignature));
    initializedAnnRef.current = true;
    setAnnouncements(sorted);
  }, []);

  // Persistent real-time public SSE stream for `/` and `/transfer`:
  // - Sub-second live sync for announcements, releases & admin notices (zero manual refresh)
  // - Immediate server-side offline detection when browser tab closes (zero ghost sessions)
  const isPublicRoute = route !== '/admin';
  useEffect(() => {
    if (!isPublicRoute) return;

    // Fast fallback fetch in parallel in case EventSource is unavailable
    if (typeof EventSource === 'undefined') {
      api
        .getLatestRelease('arm64-v8a')
        .then(setLatestRelease)
        .catch(() => setLatestRelease(null))
        .finally(() => setReleaseChecked(true));
      api
        .getActiveAnnouncements('web')
        .then((res) => applyAnnouncementsSnapshot(res.announcements || [], false))
        .catch(() => setAnnouncements([]));
      return;
    }

    const initialView = route === '/transfer' ? '网页互传工作台' : '官网首页';
    const closeStream = openPublicLiveStream({
      initialView,
      onInit: ({ announcements: initAnns, latestRelease: initRel }) => {
        setLatestRelease(initRel);
        setReleaseChecked(true);
        applyAnnouncementsSnapshot(initAnns, false);
      },
      onAnnouncements: (nextAnns) => {
        applyAnnouncementsSnapshot(nextAnns, true);
      },
      onRelease: (nextRel) => {
        setLatestRelease(nextRel);
        setReleaseChecked(true);
      },
      onRemoteCommand: (cmd) => {
        if (cmd.type === 'toast_notice' && cmd.message) {
          setLiveToast({
            id: cmd.id || `notice_${Date.now()}`,
            kind: 'notice',
            level: 'info',
            title: '收到来自站长的实时消息',
            body: cmd.message
          });
        }
      }
    });

    const onPageHide = () => {
      closeStream();
      sendPresenceHeartbeat(initialView, 'offline');
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      closeStream();
    };
  }, [isPublicRoute, applyAnnouncementsSnapshot]);

  // Visit/dwell telemetry + live currentView presence update on SPA navigation between `/` and `/transfer`
  useEffect(() => {
    if (route === '/admin') return;
    const viewLabel = route === '/transfer' ? '网页互传工作台' : '官网首页';
    routeEnteredAtRef.current = Date.now();
    sendVisitBeacon(
      route,
      route === '/transfer' ? 'transfer_enter' : 'web_visit',
      route === '/transfer' ? '进入网页互传工作台' : '访问流匣官网首页'
    );
    sendPresenceHeartbeat(viewLabel, 'online');

    const flushDwell = () => {
      const elapsedSec = Math.round((Date.now() - routeEnteredAtRef.current) / 1000);
      if (elapsedSec >= 2) {
        routeEnteredAtRef.current = Date.now();
        sendDwellBeacon(route, elapsedSec);
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDwell();
      } else {
        routeEnteredAtRef.current = Date.now();
        sendPresenceHeartbeat(viewLabel, 'online');
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      flushDwell();
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [route]);

  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash) {
      window.setTimeout(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } else {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [route]);

  const navigate = (next: RoutePath, hash?: string, nextSearch?: string) => {
    const queryPart = nextSearch ? (nextSearch.startsWith('?') ? nextSearch : `?${nextSearch}`) : '';
    const targetUrl = `${next}${queryPart}${hash ? `#${hash}` : ''}`;
    setNavTick((n) => n + 1);

    if (next !== route || window.location.search !== queryPart) {
      const applyRouteChange = () => {
        window.history.pushState({}, '', targetUrl);
        flushSync(() => {
          setRoute(next);
          setSearch(queryPart);
        });
      };

      const finishScrollAndFocus = () => {
        if (hash) {
          window.setTimeout(() => {
            document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
          }, 60);
        } else {
          window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
          const mainEl = document.getElementById('main-content');
          mainEl?.focus({ preventScroll: true });
        }
      };

      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const docWithVt = document as Document & {
        startViewTransition?: (cb: () => void) => { finished: Promise<void> };
      };

      if (!prefersReduced && next !== route && next !== '/admin' && route !== '/admin' && typeof docWithVt.startViewTransition === 'function') {
        const vt = docWithVt.startViewTransition(applyRouteChange);
        vt.finished.finally(finishScrollAndFocus);
      } else {
        applyRouteChange();
        finishScrollAndFocus();
      }
      return;
    }

    if (hash) {
      window.history.replaceState({}, '', targetUrl);
      document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
    } else {
      window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }
  };

  const triggerDownload = (url = '/dl/latest?abi=arm64-v8a') => {
    if (url.startsWith('/dl/latest')) {
      const targetAbi = new URLSearchParams(url.split('?')[1] || '').get('abi') || 'arm64-v8a';
      if (!releaseChecked) {
        void api
          .getLatestRelease(targetAbi)
          .then((rel) => {
            if (targetAbi === 'arm64-v8a') setLatestRelease(rel);
            setReleaseChecked(true);
            setDownloadNotice(null);
            sendVisitBeacon(route, 'download_click', targetAbi === 'arm64-v8a' ? '下载 64 位主流安装包' : '下载 32 位兼容安装包');
            const absUrl = `${window.location.origin}${url}`;
            if (inAppKind !== 'none') {
              setWechatGuideUrl(absUrl);
              return;
            }
            window.location.href = url;
          })
          .catch(() => {
            setReleaseChecked(true);
            setDownloadNotice('暂未发布该架构安装包，请稍候重试或先使用「打开网页互传」。');
          });
        return;
      }
      if (targetAbi === 'arm64-v8a' && !latestRelease) {
        setDownloadNotice('首版安卓安装包正在发布上架中，请稍候刷新重试，或先点击「打开网页互传」体验。');
        return;
      }
      if (targetAbi !== 'arm64-v8a') {
        void api
          .getLatestRelease(targetAbi)
          .then(() => {
            setDownloadNotice(null);
            sendVisitBeacon(route, 'download_click', '下载 32 位兼容安装包');
            const absUrl = `${window.location.origin}${url}`;
            if (inAppKind !== 'none') {
              setWechatGuideUrl(absUrl);
              return;
            }
            window.location.href = url;
          })
          .catch(() => {
            setDownloadNotice('暂未发布该架构安装包，建议下载主流 64 位版本。');
          });
        return;
      }
    }
    setDownloadNotice(null);
    sendVisitBeacon(route, 'download_click', '下载 64 位主流安装包');
    const absUrl = url.startsWith('http') ? url : `${window.location.origin}${url}`;
    if (inAppKind !== 'none') {
      setWechatGuideUrl(absUrl);
      return;
    }
    window.location.href = url;
  };

  useEffect(() => {
    if (autoDownloadHandled || !releaseChecked) return;
    const dlAbi = new URLSearchParams(search).get('download');
    if (!dlAbi) return;
    setAutoDownloadHandled(true);
    const safeAbi = dlAbi === 'armeabi-v7a' || dlAbi === 'universal' ? dlAbi : 'arm64-v8a';
    triggerDownload(`/dl/latest?abi=${safeAbi}`);
  }, [autoDownloadHandled, releaseChecked, search]);

  const handleDismissBanner = useCallback((sig: string) => {
    setDismissedAnnSigs((prev) => {
      const next = prev.includes(sig) ? prev : [...prev, sig];
      try {
        window.sessionStorage.setItem('liuxia_dismissed_ann_sigs_v2', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const hasUrgentAnnouncement = announcements.some((a) => a.level === 'urgent');

  return (
    <div style={{ minBlockSize: '100dvh', display: 'flex', flexDirection: 'column' }}>
      {route !== '/admin' && <div className="scroll-progress-bar" aria-hidden="true" />}
      {route !== '/admin' && (
        <Navbar
          currentPath={route}
          onNavigate={navigate}
          onDownload={() => triggerDownload()}
          announcementCount={announcements.length}
          hasUrgentAnnouncement={hasUrgentAnnouncement}
          onOpenAnnouncements={() => setAnnModalOpen(true)}
        />
      )}

      {route !== '/admin' && (
        <AnnouncementCenter
          announcements={announcements}
          dismissedSigs={dismissedAnnSigs}
          modalOpen={annModalOpen}
          liveToast={liveToast}
          onDismissBanner={handleDismissBanner}
          onOpenModal={() => setAnnModalOpen(true)}
          onCloseModal={() => setAnnModalOpen(false)}
          onDismissToast={() => setLiveToast(null)}
        />
      )}

      {downloadNotice && route !== '/admin' && (
        <div
          role="status"
          style={{
            background: 'var(--surface-obsidian)',
            color: '#faf8f5',
            padding: '10px 16px',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap'
          }}
        >
          <span>{downloadNotice}</span>
          <button
            type="button"
            onClick={() => setDownloadNotice(null)}
            style={{
              background: 'rgba(255,255,255,0.14)',
              color: '#ffffff',
              border: 'none',
              borderRadius: 999,
              padding: '3px 12px',
              minBlockSize: 28,
              cursor: 'pointer',
              fontSize: 12
            }}
          >
            知道了
          </button>
        </div>
      )}

      <div style={{ flex: 1 }}>
        {route === '/' && (
          <HomePage
            latestRelease={latestRelease}
            onNavigate={navigate}
            onTriggerDownload={() => triggerDownload()}
            onTrackTool={(detail) => sendVisitBeacon('/', 'tool_use', detail)}
          />
        )}
        {route === '/transfer' && (
          <TransferPage
            search={search}
            navTick={navTick}
            onOpenFeedback={() => setFeedbackOpen(true)}
          />
        )}
        {route === '/admin' && (
          <Suspense
            fallback={
              <main className="band">
                <div className="container">
                  <p style={{ color: 'var(--ink-tertiary)', fontSize: 14 }}>正在加载可视化管理控制台...</p>
                </div>
              </main>
            }
          >
            <AdminLayout onNavigate={navigate} />
          </Suspense>
        )}
      </div>

      {route !== '/admin' && (
        <EditorialFooter
          onNavigate={navigate}
          onTriggerDownload={triggerDownload}
          onOpenFeedback={() => setFeedbackOpen(true)}
          canInstallPwa={Boolean(installPrompt)}
          onInstallPwa={() => void handleInstallPwa()}
        />
      )}

      <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />

      <WeChatGuideOverlay
        visible={wechatGuideUrl !== null}
        browserKind={inAppKind}
        downloadUrl={wechatGuideUrl || `${window.location.origin}/dl/latest`}
        onClose={() => setWechatGuideUrl(null)}
      />
    </div>
  );
}
