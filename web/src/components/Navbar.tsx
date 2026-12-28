import { useState } from 'react';
import { useScrolledHeader } from '../hooks/useScrollReveal';
import { IconClose, IconDownload, IconMenu, IconTransfer } from './Icons';

export type RoutePath = '/' | '/transfer' | '/admin';

interface NavbarProps {
  currentPath: RoutePath;
  onNavigate: (path: RoutePath, hash?: string) => void;
  onDownload: () => void;
}

interface NavEntry {
  key: string;
  label: string;
  path: RoutePath;
  hash?: string;
}

const PUBLIC_NAV_ITEMS: NavEntry[] = [
  { key: 'home', label: '产品概览', path: '/' },
  { key: 'capabilities', label: '核心能力', path: '/', hash: 'capabilities' },
  { key: 'playground', label: '在线工具', path: '/', hash: 'playground' },
  { key: 'workflow', label: '使用流程', path: '/', hash: 'workflow' },
  { key: 'transfer', label: '网页互传', path: '/transfer' }
];

export function Navbar({ currentPath, onNavigate, onDownload }: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const scrolled = useScrolledHeader(10);

  const go = (path: RoutePath, hash?: string) => {
    setMobileOpen(false);
    onNavigate(path, hash);
  };

  if (currentPath === '/admin') {
    return (
      <header className="admin-header">
        <div className="admin-header-brand">
          <div className="brand-mark">
            <span className="brand-emblem" style={{ background: 'linear-gradient(145deg, #111215, #0f766e)' }}>
              <IconTransfer size={14} />
            </span>
            <div style={{ display: 'grid', lineHeight: 1.15 }}>
              <span style={{ fontSize: 15, fontWeight: 600 }}>流匣控制台</span>
              <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--ink-tertiary)' }}>
                运营观测与发布中心
              </span>
            </div>
          </div>
        </div>
        <div className="admin-header-bar">
          <div className="admin-header-pill">
            <span className="status-dot status-dot-live status-dot-pulse" />
            <span>服务运行正常 · 用户传输文件永久零落盘</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => go('/transfer')}>
              网页互传
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => go('/')}>
              返回官网
            </button>
          </div>
        </div>
      </header>
    );
  }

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
