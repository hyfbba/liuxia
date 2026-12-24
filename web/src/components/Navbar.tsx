import { useState } from 'react';
import { IconDownload, IconMenu, IconTransfer } from './Icons';

export type RoutePath = '/' | '/transfer' | '/changelog' | '/admin';

interface NavbarProps {
  currentPath: RoutePath;
  onNavigate: (path: RoutePath) => void;
  onDownload: () => void;
}

const NAV_ITEMS: Array<{ path: RoutePath; label: string }> = [
  { path: '/', label: '产品概览' },
  { path: '/transfer', label: '网页互传' },
  { path: '/changelog', label: '版本与开源' }
];

export function Navbar({ currentPath, onNavigate, onDownload }: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const go = (p: RoutePath) => {
    setMobileOpen(false);
    onNavigate(p);
  };

  return (
    <header className="site-header">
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
            <IconTransfer size={16} />
          </span>
          <span>流匣</span>
        </a>

        <nav aria-label="主导航">
          <ul className="nav-links">
            {NAV_ITEMS.map((item) => (
              <li key={item.path}>
                <a
                  href={item.path}
                  className="nav-link"
                  aria-current={currentPath === item.path ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    go(item.path);
                  }}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="header-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm header-desktop-cta"
            onClick={onDownload}
          >
            <IconDownload size={15} />
            <span>下载安卓版</span>
          </button>

          <button
            type="button"
            className="mobile-menu-toggle"
            aria-expanded={mobileOpen}
            aria-label="展开导航菜单"
            onClick={() => setMobileOpen((v) => !v)}
          >
            <IconMenu size={18} />
            <span>菜单</span>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="mobile-nav-panel">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.path}
              type="button"
              className="nav-link"
              style={{ justifyContent: 'flex-start', paddingBlock: 10 }}
              aria-current={currentPath === item.path ? 'page' : undefined}
              onClick={() => go(item.path)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginBlockStart: 6 }}
            onClick={() => {
              setMobileOpen(false);
              onDownload();
            }}
          >
            <IconDownload size={16} />
            <span>下载安卓安装包</span>
          </button>
        </div>
      )}
    </header>
  );
}
