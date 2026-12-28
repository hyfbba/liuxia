import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, type AnnouncementInfo, type ReleaseInfo } from './api/client';
import { Navbar, type RoutePath } from './components/Navbar';
import { EditorialFooter } from './components/EditorialFooter';
import { WeChatGuideOverlay } from './components/WeChatGuideOverlay';
import { detectCurrentInAppBrowser } from './protocol/ua';
import { sendDwellBeacon, sendPresenceHeartbeat, sendVisitBeacon } from './protocol/telemetryBeacon';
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
  const [dismissedAnnIds, setDismissedAnnIds] = useState<number[]>(() => {
    try {
      const raw = window.sessionStorage.getItem('liuxia_dismissed_anns_v1');
      return raw ? (JSON.parse(raw) as number[]) : [];
    } catch {
      return [];
    }
  });
  const [releaseChecked, setReleaseChecked] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [wechatGuideUrl, setWechatGuideUrl] = useState<string | null>(null);
  const [autoDownloadHandled, setAutoDownloadHandled] = useState(false);
  const inAppKind = detectCurrentInAppBrowser();
  const routeEnteredAtRef = useRef<number>(Date.now());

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

  useEffect(() => {
    api
      .getLatestRelease('arm64-v8a')
      .then(setLatestRelease)
      .catch(() => setLatestRelease(null))
      .finally(() => setReleaseChecked(true));
    api
      .getActiveAnnouncements('web')
      .then((res) => {
        const weight = (lvl: string) => (lvl === 'urgent' ? 0 : lvl === 'warning' ? 1 : 2);
        const sorted = [...(res.announcements || [])].sort((a, b) => weight(a.level) - weight(b.level));
        setAnnouncements(sorted);
      })
      .catch(() => setAnnouncements([]));
  }, []);

  // Rich visitor beacon on page enter + reliable online presence (keeps open background tabs online!)
  useEffect(() => {
    if (route === '/admin') return;
    const viewLabel = route === '/transfer' ? '网页互传工作台' : '官网首页';
    routeEnteredAtRef.current = Date.now();
    const handleCommands = (cmds: { type: string; message?: string }[]) => {
      for (const cmd of cmds) {
        if (cmd.type === 'toast_notice' && cmd.message) {
          setRemoteNotice(cmd.message);
        }
      }
    };
    sendVisitBeacon(
      route,
      route === '/transfer' ? 'transfer_enter' : 'web_visit',
      route === '/transfer' ? '进入网页互传工作台' : '访问流匣官网首页'
    );
    sendPresenceHeartbeat(viewLabel, 'online', handleCommands);

    let tickCount = 0;
    const hbTimer = window.setInterval(() => {
      tickCount += 1;
      if (document.visibilityState === 'visible') {
        sendPresenceHeartbeat(viewLabel, 'online', handleCommands);
      } else if (tickCount % 2 === 0) {
        // Keep open background tabs visible (~50s interval, safely within 120s TTL) instead of falsely marking offline
        sendPresenceHeartbeat(`${viewLabel}（后台标签）`, 'background', handleCommands);
      }
    }, 25000);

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
        sendPresenceHeartbeat(`${viewLabel}（后台标签）`, 'background', handleCommands);
      } else {
        routeEnteredAtRef.current = Date.now();
        sendPresenceHeartbeat(viewLabel, 'online', handleCommands);
      }
    };
    const onPageHide = () => {
      flushDwell();
      sendPresenceHeartbeat(viewLabel, 'offline');
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.clearInterval(hbTimer);
      flushDwell();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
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

  return (
    <div style={{ minBlockSize: '100dvh', display: 'flex', flexDirection: 'column' }}>
      {route !== '/admin' && <div className="scroll-progress-bar" aria-hidden="true" />}
      {route !== '/admin' && (
        <Navbar currentPath={route} onNavigate={navigate} onDownload={() => triggerDownload()} />
      )}

      {(() => {
        const visibleAnn = announcements.find((a) => !dismissedAnnIds.includes(a.id));
        if (!visibleAnn || route === '/admin') return null;
        return (
          <div
            role="status"
            style={{
              background:
                visibleAnn.level === 'urgent'
                  ? 'var(--danger-tint)'
                  : visibleAnn.level === 'warning'
                    ? 'var(--warning-tint)'
                    : 'var(--brand-celadon-tint)',
              color:
                visibleAnn.level === 'urgent'
                  ? 'var(--danger)'
                  : visibleAnn.level === 'warning'
                    ? 'var(--warning)'
                    : 'var(--brand-celadon)',
              padding: '9px 16px',
              fontSize: 13,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              borderBlockEnd: '1px solid var(--border-hairline)'
            }}
          >
            <strong>{visibleAnn.title}</strong>
            <span>{visibleAnn.content}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minBlockSize: 28, padding: '2px 10px' }}
              onClick={() =>
                setDismissedAnnIds((prev) => {
                  const next = prev.includes(visibleAnn.id) ? prev : [...prev, visibleAnn.id];
                  try {
                    window.sessionStorage.setItem('liuxia_dismissed_anns_v1', JSON.stringify(next));
                  } catch {
                    // ignore
                  }
                  return next;
                })
              }
            >
              收起
            </button>
          </div>
        );
      })()}

      {remoteNotice && route !== '/admin' && (
        <div
          role="status"
          style={{
            background: 'var(--brand-celadon-tint)',
            color: 'var(--brand-celadon)',
            padding: '10px 16px',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
            borderBlockEnd: '1px solid var(--border-hairline)'
          }}
        >
          <strong>站长实时提醒：</strong>
          <span>{remoteNotice}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ minBlockSize: 28, padding: '2px 10px' }}
            onClick={() => setRemoteNotice(null)}
          >
            知道了
          </button>
        </div>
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
