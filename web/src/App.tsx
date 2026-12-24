import { useEffect, useState } from 'react';
import { api, type ReleaseInfo } from './api/client';
import { Navbar, type RoutePath } from './components/Navbar';
import { EditorialFooter } from './components/EditorialFooter';
import { WeChatGuideOverlay } from './components/WeChatGuideOverlay';
import { detectCurrentInAppBrowser } from './protocol/ua';
import { HomePage } from './pages/HomePage';
import { TransferPage } from './pages/TransferPage';
import { AdminLayout } from './pages/admin/AdminLayout';

function normalizeRoute(pathname: string): RoutePath {
  if (pathname.startsWith('/transfer')) return '/transfer';
  if (pathname.startsWith('/admin')) return '/admin';
  return '/';
}

export function App() {
  const [route, setRoute] = useState<RoutePath>(() => normalizeRoute(window.location.pathname));
  const [latestRelease, setLatestRelease] = useState<ReleaseInfo | null>(null);
  const [releaseChecked, setReleaseChecked] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [wechatGuideUrl, setWechatGuideUrl] = useState<string | null>(null);
  const inAppKind = detectCurrentInAppBrowser();

  useEffect(() => {
    const onPop = () => setRoute(normalizeRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (route === '/admin') return;
    api
      .getLatestRelease('arm64-v8a')
      .then(setLatestRelease)
      .catch(() => setLatestRelease(null))
      .finally(() => setReleaseChecked(true));
  }, [route]);

  useEffect(() => {
    if (!window.location.hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [route]);

  const navigate = (next: RoutePath, hash?: string) => {
    const targetUrl = hash ? `${next}#${hash}` : next;
    if (next !== route) {
      window.history.pushState({}, '', targetUrl);
      setRoute(next);
      if (hash) {
        window.setTimeout(() => {
          document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
        }, 60);
      } else {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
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
    if (releaseChecked && !latestRelease && url.startsWith('/dl/latest')) {
      setDownloadNotice('首版安卓安装包正在发布上架中，请稍候刷新重试，或先点击「打开网页互传」体验。');
      return;
    }
    setDownloadNotice(null);
    const absUrl = url.startsWith('http') ? url : `${window.location.origin}${url}`;
    if (inAppKind !== 'none') {
      setWechatGuideUrl(absUrl);
      return;
    }
    window.location.href = url;
  };

  return (
    <div style={{ minBlockSize: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <Navbar currentPath={route} onNavigate={navigate} onDownload={() => triggerDownload()} />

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
          />
        )}
        {route === '/transfer' && <TransferPage />}
        {route === '/admin' && <AdminLayout />}
      </div>

      {route !== '/admin' && (
        <EditorialFooter onNavigate={navigate} onTriggerDownload={triggerDownload} />
      )}

      <WeChatGuideOverlay
        visible={wechatGuideUrl !== null}
        browserKind={inAppKind}
        downloadUrl={wechatGuideUrl || `${window.location.origin}/dl/latest`}
        onClose={() => setWechatGuideUrl(null)}
      />
    </div>
  );
}
