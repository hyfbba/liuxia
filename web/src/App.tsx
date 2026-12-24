import { useEffect, useState } from 'react';
import { api, type ReleaseInfo } from './api/client';
import { Navbar, type RoutePath } from './components/Navbar';
import { WeChatGuideOverlay } from './components/WeChatGuideOverlay';
import { detectCurrentInAppBrowser } from './protocol/ua';
import { HomePage } from './pages/HomePage';
import { TransferPage } from './pages/TransferPage';
import { ChangelogPage } from './pages/ChangelogPage';
import { AdminLayout } from './pages/admin/AdminLayout';

function normalizeRoute(pathname: string): RoutePath {
  if (pathname.startsWith('/transfer')) return '/transfer';
  if (pathname.startsWith('/changelog')) return '/changelog';
  if (pathname.startsWith('/admin')) return '/admin';
  return '/';
}

export function App() {
  const [route, setRoute] = useState<RoutePath>(() => normalizeRoute(window.location.pathname));
  const [latestRelease, setLatestRelease] = useState<ReleaseInfo | null>(null);
  const [releases, setReleases] = useState<ReleaseInfo[]>([]);
  const [wechatGuideUrl, setWechatGuideUrl] = useState<string | null>(null);
  const inAppKind = detectCurrentInAppBrowser();

  useEffect(() => {
    const onPop = () => setRoute(normalizeRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    api.getLatestRelease('arm64-v8a').then(setLatestRelease).catch(() => setLatestRelease(null));
    api
      .getPublicReleases()
      .then((res) => setReleases(res.releases || []))
      .catch(() => setReleases([]));
  }, [route]);

  const navigate = (next: RoutePath) => {
    if (next !== route) {
      window.history.pushState({}, '', next);
      setRoute(next);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const triggerDownload = (url = '/dl/latest?abi=arm64-v8a') => {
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

      <div style={{ flex: 1 }}>
        {route === '/' && (
          <HomePage
            latestRelease={latestRelease}
            onNavigate={navigate}
            onTriggerDownload={() => triggerDownload()}
          />
        )}
        {route === '/transfer' && <TransferPage />}
        {route === '/changelog' && (
          <ChangelogPage releases={releases} onDownloadRelease={triggerDownload} />
        )}
        {route === '/admin' && <AdminLayout />}
      </div>

      {route !== '/admin' && (
        <footer className="site-footer">
          <div className="container footer-inner">
            <div>流匣 · 开源跨端文件深度处理与零落盘高速互传工作站</div>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              <a
                href="/transfer"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/transfer');
                }}
              >
                网页互传
              </a>
              <a
                href="/changelog"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/changelog');
                }}
              >
                版本校验
              </a>
              <a
                href="/admin"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/admin');
                }}
              >
                管理后台
              </a>
            </div>
          </div>
        </footer>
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
