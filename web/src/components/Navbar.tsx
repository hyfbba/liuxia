import { useState } from 'react';
import { useScrolledHeader } from '../hooks/useScrollReveal';
import { IconBell, IconClose, IconDownload, IconMenu, IconTransfer } from './Icons';

export type RoutePath = '/' | '/transfer' | '/admin';

interface NavbarProps {
  currentPath: RoutePath;
  onNavigate: (path: RoutePath, hash?: string) => void;
  onDownload: () => void;
  announcementCount?: number;
  hasUrgentAnnouncement?: boolean;
  onOpenAnnouncements?: () => void;
}

interface NavEntry {
  key: string;
  label: string;
  path: RoutePath;
  hash?: string;
}

const PUBLIC_NAV_ITEMS: NavEntry[] = [
  { key: 'home', label: '产品概览', path: '/' },
  { key: 'desktop', label: '电脑桌面端', path: '/', hash: 'desktop' },
  { key: 'capabilities', label: '核心能力', path: '/', hash: 'capabilities' },
  { key: 'playground', label: '在线工具', path: '/', hash: 'playground' },
  { key: 'workflow', label: '使用流程', path: '/', hash: 'workflow' },
  { key: 'transfer', label: '网页互传', path: '/transfer' }
];

export function Navbar({
  currentPath,
  onNavigate,
  onDownload,
  announcementCount = 0,
  hasUrgentAnnouncement = false,
  onOpenAnnouncements
}: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const scrolled = useScrolledHeader(10);

  const go = (path: RoutePath, hash?: string) => {
    setMobileOpen(false);
    onNavigate(path, hash);
  };

  return (
    <header className="site-header" data-scrolled={scrolled || mobileOpen ? 'true' : 'false'}>
      <div className="container header-inner">
        <a
          href="/"
          className="brand-mark"
          onClick={(e) => {
            e.preventDefault();
            go('/');
          }}
        >
          <span className="brand-emblem">
            <IconTransfer size={14} />
          </span>
          <span>流匣</span>
        </a>

        <nav aria-label="主导航">
          <ul className="nav-links">
            {PUBLIC_NAV_ITEMS.map((item) => {
              const isCurrent =
                (!item.hash && currentPath === item.path) ||
                (item.path === '/transfer' && currentPath === '/transfer');
              const href = item.hash ? `/#${item.hash}` : item.path;
              return (
                <li key={item.key}>
                  <a
                    href={href}
                    className="nav-link"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      go(item.path, item.hash);
                    }}
                  >
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="header-actions">
          {announcementCount > 0 && onOpenAnnouncements && (
            <button
              type="button"
              className={`nav-ann-btn ${hasUrgentAnnouncement ? 'nav-ann-btn-urgent' : ''}`}
              onClick={onOpenAnnouncements}
              aria-label={`查看 ${announcementCount} 条官方公告`}
            >
              <IconBell size={14} />
              <span>公告</span>
              <span className="nav-ann-count tabular">{announcementCount}</span>
            </button>
          )}

          {currentPath !== '/transfer' && (
            <button
              type="button"
              className="btn btn-outline btn-sm mobile-quick-transfer"
              onClick={() => go('/transfer')}
            >
              <span>网页互传</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary btn-sm header-desktop-cta"
            onClick={onDownload}
          >
            <IconDownload size={14} />
            <span>下载安卓版</span>
          </button>

          <button
            type="button"
            className="mobile-menu-toggle"
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? '收起导航菜单' : '展开导航菜单'}
            onClick={() => setMobileOpen((v) => !v)}
          >
            {mobileOpen ? <IconClose size={16} /> : <IconMenu size={16} />}
            <span>{mobileOpen ? '关闭' : '菜单'}</span>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="mobile-nav-panel">
          {PUBLIC_NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className="nav-link"
              style={{ justifyContent: 'flex-start', paddingBlock: 11 }}
              aria-current={!item.hash && currentPath === item.path ? 'page' : undefined}
              onClick={() => go(item.path, item.hash)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginBlockStart: 8 }}
            onClick={() => {
              setMobileOpen(false);
              onDownload();
            }}
          >
            <IconDownload size={15} />
            <span>下载安卓安装包</span>
          </button>
        </div>
      )}
    </header>
  );
}
