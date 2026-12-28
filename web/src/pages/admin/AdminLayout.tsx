import { useEffect, useState } from 'react';
import { api, onAdminUnauthorized } from '../../api/client';
import {
  IconActivity,
  IconBell,
  IconGlobe,
  IconLayers,
  IconLock,
  IconPackage,
  IconSliders,
  IconTerminal
} from '../../components/Icons';
import { AdminLoginPage } from './AdminLoginPage';
import { DashboardPanel } from './DashboardPanel';
import { AnalyticsPanel } from './AnalyticsPanel';
import { ReleasesPanel } from './ReleasesPanel';
import { ResourcesPanel } from './ResourcesPanel';
import { CloudConfigPanel } from './CloudConfigPanel';
import { CrashesPanel } from './CrashesPanel';
import { AnnouncementsPanel } from './AnnouncementsPanel';
import { AccountSecurityPanel } from './AccountSecurityPanel';

type AdminTab =
  | 'dashboard'
  | 'analytics'
  | 'crashes'
  | 'announcements'
  | 'releases'
  | 'resources'
  | 'cloud'
  | 'account';

interface TabGroup {
  heading: string;
  items: Array<{ id: AdminTab; label: string; icon: typeof IconActivity }>;
}

const TAB_GROUPS: TabGroup[] = [
  {
    heading: '观测与诊断',
    items: [
      { id: 'dashboard', label: '概览与实时监控', icon: IconActivity },
      { id: 'analytics', label: '用户与地域分布', icon: IconGlobe },
      { id: 'crashes', label: '智能日志解析', icon: IconTerminal }
    ]
  },
  {
    heading: '发布与运营',
    items: [
      { id: 'announcements', label: '公告通知管理', icon: IconBell },
      { id: 'releases', label: '版本与灰度发布', icon: IconPackage },
      { id: 'resources', label: '按需资源与预设', icon: IconLayers },
      { id: 'cloud', label: '机型云控降级', icon: IconSliders }
    ]
  },
  {
    heading: '安全',
    items: [{ id: 'account', label: '账号与安全', icon: IconLock }]
  }
];

interface SidebarStats {
  onlinePeers: number;
  openDiagnostics: number;
  activeAnnouncements: number;
}

export function AdminLayout() {
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [sidebarStats, setSidebarStats] = useState<SidebarStats>({
    onlinePeers: 0,
    openDiagnostics: 0,
    activeAnnouncements: 0
  });

  useEffect(() => {
    const unsub = onAdminUnauthorized(() => {
      setAdminUser(null);
    });
    api
      .adminMe()
      .then((res) => setAdminUser(res.username))
      .catch(() => setAdminUser(null))
      .finally(() => setChecking(false));
    return unsub;
  }, []);

  useEffect(() => {
    if (!adminUser) return;
    let disposed = false;
    const pullStats = () => {
      api
        .adminDashboard()
        .then((d) => {
          if (disposed) return;
          setSidebarStats({
            onlinePeers: d.signaling?.onlinePeers ?? 0,
            openDiagnostics: d.diagnostics?.openCount ?? d.crashCount ?? 0,
            activeAnnouncements: d.activeAnnouncements ?? 0
          });
        })
        .catch(() => {});
    };
    pullStats();
    const timer = window.setInterval(pullStats, 25000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [adminUser]);

  const handleLogout = async () => {
    try {
      await api.adminLogout();
    } finally {
      setAdminUser(null);
    }
  };

  if (checking) {
    return (
      <main className="admin-login-stage">
        <div className="admin-card" style={{ padding: '24px 32px', textAlign: 'center' }}>
          <p style={{ margin: 0, color: 'var(--ink-secondary)', fontSize: 14 }}>正在校验管理员登录状态...</p>
        </div>
      </main>
    );
  }

  if (!adminUser) {
    return <AdminLoginPage onSuccess={setAdminUser} />;
  }

  const renderBadge = (id: AdminTab) => {
    if (id === 'dashboard' && sidebarStats.onlinePeers > 0) {
      return (
        <span className="admin-nav-badge admin-nav-badge-live" title="当前在线信令设备">
          <span className="status-dot status-dot-live" />
          {sidebarStats.onlinePeers}
        </span>
      );
    }
    if (id === 'crashes' && sidebarStats.openDiagnostics > 0) {
      return (
        <span className="admin-nav-badge admin-nav-badge-danger" title="待处理诊断工单">
          {sidebarStats.openDiagnostics}
        </span>
      );
    }
    if (id === 'announcements' && sidebarStats.activeAnnouncements > 0) {
      return (
        <span className="admin-nav-badge" title="正在展示的公告数量">
          {sidebarStats.activeAnnouncements}
        </span>
      );
    }
    return null;
  };

  const avatarGlyph = (adminUser.trim().slice(0, 1) || '管').toUpperCase();

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar" aria-label="后台功能菜单">
        {TAB_GROUPS.map((group) => (
          <div key={group.heading} style={{ display: 'contents' }}>
            <div className="admin-sidebar-section">{group.heading}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="admin-nav-btn"
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => setActiveTab(item.id)}
                >
                  <span className="admin-nav-icon">
                    <Icon size={15} />
                  </span>
                  <span className="admin-nav-label">{item.label}</span>
                  {renderBadge(item.id)}
                </button>
              );
            })}
          </div>
        ))}

        <div className="admin-sidebar-profile">
          <div className="admin-profile-card">
            <span className="admin-profile-avatar" aria-hidden="true">
              {avatarGlyph}
            </span>
            <div style={{ minInlineSize: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  color: 'var(--ink-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                {adminUser}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>系统管理员 · 已加密认证</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            style={{ inlineSize: '100%' }}
            onClick={() => void handleLogout()}
          >
            退出当前登录
          </button>
        </div>
      </aside>

      <main className="admin-main">
        {activeTab === 'dashboard' && <DashboardPanel />}
        {activeTab === 'analytics' && <AnalyticsPanel />}
        {activeTab === 'crashes' && <CrashesPanel />}
        {activeTab === 'announcements' && <AnnouncementsPanel />}
        {activeTab === 'releases' && <ReleasesPanel />}
        {activeTab === 'resources' && <ResourcesPanel />}
        {activeTab === 'cloud' && <CloudConfigPanel />}
        {activeTab === 'account' && (
          <AccountSecurityPanel
            currentUsername={adminUser}
            onUsernameUpdated={(next) => setAdminUser(next)}
          />
        )}
      </main>
    </div>
  );
}
