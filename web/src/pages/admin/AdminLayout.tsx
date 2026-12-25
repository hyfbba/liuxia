import { useEffect, useState } from 'react';
import { api } from '../../api/client';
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

const TABS: Array<{ id: AdminTab; label: string }> = [
  { id: 'dashboard', label: '概览与实时监控' },
  { id: 'analytics', label: '用户与地域分布' },
  { id: 'crashes', label: '智能日志解析' },
  { id: 'announcements', label: '公告通知管理' },
  { id: 'releases', label: '版本与灰度发布' },
  { id: 'resources', label: '按需资源与预设' },
  { id: 'cloud', label: '机型云控降级' },
  { id: 'account', label: '账号与安全' }
];

export function AdminLayout() {
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');

  useEffect(() => {
    api
      .adminMe()
      .then((res) => setAdminUser(res.username))
      .catch(() => setAdminUser(null))
      .finally(() => setChecking(false));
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
          <p style={{ color: 'var(--ink-tertiary)' }}>正在校验管理员会话...</p>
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
        <div style={{ padding: '8px 12px 14px', borderBlockEnd: '1px solid var(--border-hairline)', marginBlockEnd: 6 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>流匣运维控制台</div>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>当前账号：{adminUser}</div>
        </div>

        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="nav-link"
            style={{ justifyContent: 'flex-start', paddingBlock: 10 }}
            aria-current={activeTab === t.id ? 'page' : undefined}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label}
          </button>
        ))}

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ marginBlockStart: 'auto', justifyContent: 'flex-start', color: 'var(--danger)' }}
          onClick={() => void handleLogout()}
        >
          退出登录
        </button>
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
