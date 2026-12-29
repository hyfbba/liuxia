import { Clipboard, Lock, Settings, Zap } from 'lucide-react';
import type { NavTab } from '../state/appStore';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  memoryMb: number;
  closeToTray: boolean;
  bufferMb: number;
}

const NAV_ITEMS: Array<{ key: NavTab; label: string; icon: typeof Zap }> = [
  { key: 'transfer', label: '千兆快传', icon: Zap },
  { key: 'clipboard', label: '剪切板', icon: Clipboard },
  { key: 'vault', label: '加密校验', icon: Lock },
  { key: 'settings', label: '设置护盘', icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  memoryMb,
  closeToTray,
  bufferMb,
}: SidebarProps) {
  return (
    <aside className="lx-sidebar" aria-label="主导航">
      <nav className="lx-nav-list">
        {NAV_ITEMS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            className={`lx-nav-item ${activeTab === key ? 'active' : ''}`}
            aria-current={activeTab === key ? 'page' : undefined}
            onClick={() => onSelectTab(key)}
          >
            <Icon size={16} strokeWidth={1.75} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <div className="lx-guard-card">
        <div className="lx-guard-row">
          <span className="lx-dot" />
          <span className="tabular">
            {closeToTray ? '托盘省电' : '标准常驻'} · {Math.max(1, Math.round(memoryMb))} MB
          </span>
        </div>
        <div className="lx-guard-sub">SSD 护盘已开启 · {bufferMb} MB 直写</div>
      </div>
    </aside>
  );
}
