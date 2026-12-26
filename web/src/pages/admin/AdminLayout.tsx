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

export function AdminLayout() {
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');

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

  const handleLogout = async () => {
    try {
      await api.adminLogout();
    } finally {
      setAdminUser(null);
    }
  };

  if (checking) {
    return (
      <main className="band">
        <div className="container">
          <p style={{ color: 'var(--ink-tertiary)', fontSize: 14 }}>正在校验管理员会话...</p>
        </div>
      </main>
    );
  }

  if (!adminUser) {
    return <AdminLoginPage onSuccess={setAdminUser} />;
  }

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
                  <Icon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}

        <div
          className="admin-sidebar-footer"
          style={{
            marginBlockStart: 'auto',
            paddingBlockStart: 14,
            borderBlockStart: '1px solid var(--border-hairline)',
            display: 'grid',
            gap: 8
          }}
        >
          <div style={{ paddingInline: 10, fontSize: 12, color: 'var(--ink-tertiary)' }}>
            当前账号：<strong style={{ color: 'var(--ink-primary)' }}>{adminUser}</strong>
          </div>
          <button
            type="button"
            className="admin-nav-btn"
            style={{ color: 'var(--danger)' }}
            onClick={() => void handleLogout()}
          >
            退出登录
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
