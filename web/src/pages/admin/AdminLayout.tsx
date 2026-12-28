import { useEffect, useMemo, useRef, useState } from 'react';
import { api, onAdminUnauthorized } from '../../api/client';
import {
  IconActivity,
  IconBell,
  IconClose,
  IconGlobe,
  IconHeartPulse,
  IconLayers,
  IconLock,
  IconLogOut,
  IconMaximize,
  IconPackage,
  IconPalette,
  IconPhone,
  IconRefresh,
  IconSearch,
  IconShield,
  IconSidebarToggle,
  IconSliders,
  IconTerminal,
  IconTransfer
} from '../../components/Icons';
import type { RoutePath } from '../../components/Navbar';
import { AdminLoginPage } from './AdminLoginPage';
import { AdminLiveProvider, useAdminLive } from './AdminLiveContext';
import { DashboardPanel } from './DashboardPanel';
import { OnlineDevicesPanel } from './OnlineDevicesPanel';
import { AnalyticsPanel } from './AnalyticsPanel';
import { ReleasesPanel } from './ReleasesPanel';
import { ResourcesPanel } from './ResourcesPanel';
import { CloudConfigPanel } from './CloudConfigPanel';
import { CrashesPanel } from './CrashesPanel';
import { FeedbackPanel } from './FeedbackPanel';
import { AnnouncementsPanel } from './AnnouncementsPanel';
import { AccountSecurityPanel } from './AccountSecurityPanel';
import { HealthCheckupPanel } from './HealthCheckupPanel';
import { SecurityOpsPanel } from './SecurityOpsPanel';
import {
  ADMIN_THEME_PRESETS,
  AdminAppearanceDrawer,
  AdminCommandPalette,
  AdminThemeProvider,
  type AdminPreferences,
  type AdminThemePresetKey,
  type CommandEntry
} from './AdminWidgets';

export type AdminTab =
  | 'dashboard'
  | 'devices'
  | 'analytics'
  | 'crashes'
  | 'feedback'
  | 'announcements'
  | 'releases'
  | 'resources'
  | 'cloud'
  | 'security'
  | 'checkup'
  | 'account';

interface TabMeta {
  id: AdminTab;
  label: string;
  shortLabel: string;
  desc: string;
  group: string;
  keywords: string;
  icon: typeof IconActivity;
}

const TAB_ITEMS: TabMeta[] = [
  {
    id: 'dashboard',
    label: '工作台概览',
    shortLabel: '工作台',
    desc: '运营总览、实时事件流、双周期趋势与近 30 分钟服务端负载',
    group: '观测与分析',
    keywords: '首页 概览 工作台 监控 趋势 中继 实时 事件',
    icon: IconActivity
  },
  {
    id: 'devices',
    label: '实时在线设备',
    shortLabel: '在线设备',
    desc: '毫秒级监控在线安卓客户端、网页终端硬件画像、电量与互传状态',
    group: '观测与分析',
    keywords: '在线 设备 手机 型号 电量 实时 监控 信令 配对',
    icon: IconPhone
  },
  {
    id: 'analytics',
    label: '访客与地域大屏',
    shortLabel: '访客大屏',
    desc: '全国热力地图、24 小时高峰、转化漏斗、访客轨迹与表格导出',
    group: '观测与分析',
    keywords: '访客 地图 省份 来源 转化 画像 导出 excel 轨迹',
    icon: IconGlobe
  },
  {
    id: 'crashes',
    label: '智能日志与审计',
    shortLabel: '智能日志',
    desc: '崩溃根因聚合、侧滑诊断抽屉、批量处置与后台安全审计轨迹',
    group: '观测与分析',
    keywords: '崩溃 闪退 日志 审计 排查 工单 抽屉',
    icon: IconTerminal
  },
  {
    id: 'feedback',
    label: '用户反馈工单',
    shortLabel: '用户反馈',
    desc: '接收官网与安卓端提交的故障反馈、功能建议并记录处理进度',
    group: '观测与分析',
    keywords: '反馈 建议 意见 工单 客服 回复',
    icon: IconBell
  },
  {
    id: 'announcements',
    label: '公告通知管理',
    shortLabel: '公告管理',
    desc: '双端实时预览、快捷模板与官网/安卓客户端全局通告',
    group: '发布与运营',
    keywords: '公告 通知 弹窗 维护 推送 预览 模板',
    icon: IconBell
  },
  {
    id: 'releases',
    label: '版本与灰度发布',
    shortLabel: '版本发布',
    desc: '分架构上传正式安装包、二维码直链分发与灰度策略',
    group: '发布与运营',
    keywords: '版本 发布 安装包 更新 灰度 下载 二维码',
    icon: IconPackage
  },
  {
    id: 'resources',
    label: '按需资源与预设',
    shortLabel: '按需资源',
    desc: '托管离线文字识别语言包与场景转码预设',
    group: '发布与运营',
    keywords: '资源 词库 预设 模板 瘦身',
    icon: IconLayers
  },
  {
    id: 'cloud',
    label: '机型云控降级',
    shortLabel: '机型云控',
    desc: '按品牌、机型与系统版本动态下发编解码与渲染降级参数',
    group: '发布与运营',
    keywords: '云控 降级 机型 适配 液态玻璃 硬编',
    icon: IconSliders
  },
  {
    id: 'security',
    label: '安全防护与告警',
    shortLabel: '防护告警',
    desc: '来源地址黑名单封禁、群机器人异常实时推送、自动清理与脱敏备份',
    group: '运维与安全',
    keywords: '封禁 黑名单 告警 推送 飞书 钉钉 备份 清理 保留',
    icon: IconShield
  },
  {
    id: 'checkup',
    label: '系统体检与简报',
    shortLabel: '系统体检',
    desc: '一键巡检零落盘与安装包完整性，导出多表运营简报',
    group: '运维与安全',
    keywords: '体检 健康 巡检 简报 日报 导出 excel 报告',
    icon: IconHeartPulse
  },
  {
    id: 'account',
    label: '账号与安全',
    shortLabel: '账号安全',
    desc: '密码强度检测、活跃会话管控与一键下线其他设备',
    group: '运维与安全',
    keywords: '密码 账号 登录 安全 修改 会话 下线',
    icon: IconLock
  }
];

const VALID_TABS = new Set<AdminTab>(TAB_ITEMS.map((t) => t.id));
const GROUPS = ['观测与分析', '发布与运营', '运维与安全'];
const PREFS_KEY = 'liuxia_admin_prefs_v3';

function readTabFromUrl(): AdminTab {
  if (typeof window === 'undefined') return 'dashboard';
  try {
    const t = new URLSearchParams(window.location.search).get('tab') as AdminTab | null;
    if (t && VALID_TABS.has(t)) return t;
  } catch {
    // ignore
  }
  return 'dashboard';
}

function writeTabToUrl(tab: AdminTab) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (tab === 'dashboard') {
      url.searchParams.delete('tab');
    } else {
      url.searchParams.set('tab', tab);
    }
    window.history.replaceState(null, '', url.pathname + url.search);
  } catch {
    // ignore
  }
}

function loadPrefs(): AdminPreferences {
  const defaults: AdminPreferences = {
    themePreset: 'obsidian-warm',
    density: 'comfortable',
    showTabsBar: true
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AdminPreferences>;
    const preset =
      parsed.themePreset && parsed.themePreset in ADMIN_THEME_PRESETS
        ? (parsed.themePreset as AdminThemePresetKey)
        : 'obsidian-warm';
    return {
      themePreset: preset,
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      showTabsBar: parsed.showTabsBar !== false
    };
  } catch {
    return defaults;
  }
}

export function AdminLayout({ onNavigate }: { onNavigate?: (path: RoutePath) => void }) {
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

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

  return (
    <AdminLiveProvider enabled={true} onAuthExpired={() => setAdminUser(null)}>
      <AdminShellInner
        adminUser={adminUser}
        onSetAdminUser={setAdminUser}
        onNavigate={onNavigate}
      />
    </AdminLiveProvider>
  );
}

function AdminShellInner({
  adminUser,
  onSetAdminUser,
  onNavigate
}: {
  adminUser: string;
  onSetAdminUser: (next: string | null) => void;
  onNavigate?: (path: RoutePath) => void;
}) {
  const live = useAdminLive();
  const initialTab = useMemo(readTabFromUrl, []);
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [openTabs, setOpenTabs] = useState<AdminTab[]>(
    initialTab === 'dashboard' ? ['dashboard'] : ['dashboard', initialTab]
  );
  const [collapsed, setCollapsed] = useState(false);
  const [prefs, setPrefs] = useState<AdminPreferences>(loadPrefs);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [syncAgoLabel, setSyncAgoLabel] = useState('刚刚同步');
  const notifRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    writeTabToUrl(activeTab);
  }, [activeTab]);

  // Live relative sync indicator ("刚刚同步" / "8 秒前")
  useEffect(() => {
    const updateLabel = () => {
      if (live.paused) {
        setSyncAgoLabel('已暂停同步');
        return;
      }
      const sec = Math.max(0, Math.floor((Date.now() - live.lastSyncAt) / 1000));
      if (sec < 5) setSyncAgoLabel('刚刚同步');
      else if (sec < 60) setSyncAgoLabel(`${sec} 秒前`);
      else setSyncAgoLabel(`${Math.floor(sec / 60)} 分钟前`);
    };
    updateLabel();
    const t = window.setInterval(updateLabel, 2000);
    return () => window.clearInterval(t);
  }, [live.lastSyncAt, live.paused]);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.key === 'Escape' && notifOpen) {
        setNotifOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [notifOpen]);

  // Close notification popover on outside click
  useEffect(() => {
    if (!notifOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [notifOpen]);

  const updatePrefs = (next: AdminPreferences) => {
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const openTab = (tab: AdminTab) => {
    setActiveTab(tab);
    setOpenTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
    setNotifOpen(false);
  };

  const closeTab = (tab: AdminTab) => {
    setOpenTabs((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((t) => t !== tab);
      if (activeTab === tab) {
        setActiveTab(next[next.length - 1] || 'dashboard');
      }
      return next;
    });
  };

  const closeOtherTabs = () => {
    setOpenTabs([activeTab]);
  };

  const goPublic = (path: RoutePath) => {
    if (onNavigate) {
      onNavigate(path);
    } else {
      window.location.href = path;
    }
  };

  const toggleFullscreen = () => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleLogout = async () => {
    try {
      await api.adminLogout();
    } finally {
      onSetAdminUser(null);
    }
  };

  const currentMeta = useMemo(
    () => TAB_ITEMS.find((t) => t.id === activeTab) || TAB_ITEMS[0],
    [activeTab]
  );

  const commandEntries = useMemo<CommandEntry[]>(() => {
    return [
      ...TAB_ITEMS.map((item) => ({
        id: `tab:${item.id}`,
        title: item.label,
        desc: item.desc,
        group: item.group,
        keywords: item.keywords,
        onSelect: () => openTab(item.id)
      })),
      {
        id: 'act:refresh',
        title: '立即同步全部实时数据',
        desc: '手动触发全控制台数据刷新与在线设备核验',
        group: '快捷操作',
        keywords: '刷新 同步 实时 更新',
        onSelect: () => live.refreshNow()
      },
      {
        id: 'act:appearance',
        title: '切换高定配色与界面布局',
        desc: '在暖瓷曜石、极简冷墨、松烟青墨与曜石深侧栏之间切换',
        group: '快捷操作',
        keywords: '主题 皮肤 颜色 侧栏 布局 暖瓷 曜石',
        onSelect: () => setDrawerOpen(true)
      },
      {
        id: 'act:transfer',
        title: '前往网页跨端互传工作台',
        desc: '打开局域网直连互传页面',
        group: '快捷跳转',
        keywords: '互传 传输 文件 局域网',
        onSelect: () => goPublic('/transfer')
      },
      {
        id: 'act:home',
        title: '返回流匣官网首页',
        desc: '查看对外展示官网与在线本地工具',
        group: '快捷跳转',
        keywords: '官网 首页 对外',
        onSelect: () => goPublic('/')
      }
    ];
  }, [live.refreshNow]);

  const avatarGlyph = (adminUser.trim().slice(0, 1) || '管').toUpperCase();
  const totalOnline = live.onlineSummary.totalOnline;
  const openDiagnostics = live.dashboard?.diagnostics?.openCount ?? live.dashboard?.crashCount ?? 0;
  const openFeedback = live.dashboard?.openFeedbackCount ?? 0;
  const blockedIps = live.dashboard?.blockedIpCount ?? 0;
  const activeAnnouncements =
    live.dashboard?.activeAnnouncements ?? live.recentAnnouncements.filter((a) => a.enabled).length;
  const alertCount = openDiagnostics + openFeedback;

  const renderBadge = (id: AdminTab) => {
    if (id === 'devices' && totalOnline > 0) {
      return <span className="admin-nav-badge admin-nav-badge-live">{totalOnline}</span>;
    }
    if (id === 'crashes' && openDiagnostics > 0) {
      return <span className="admin-nav-badge admin-nav-badge-danger">{openDiagnostics}</span>;
    }
    if (id === 'feedback' && openFeedback > 0) {
      return <span className="admin-nav-badge admin-nav-badge-danger">{openFeedback}</span>;
    }
    if (id === 'security' && blockedIps > 0) {
      return <span className="admin-nav-badge">{blockedIps}</span>;
    }
    if (id === 'announcements' && activeAnnouncements > 0) {
      return <span className="admin-nav-badge">{activeAnnouncements}</span>;
    }
    return null;
  };

  return (
    <AdminThemeProvider preset={prefs.themePreset}>
      <div
        className="admin-shell"
        data-theme-preset={prefs.themePreset}
        data-density={prefs.density}
        data-collapsed={collapsed ? 'true' : 'false'}
      >
        <aside className="admin-sidebar" aria-label="后台导航菜单">
          <div className="admin-sidebar-brand">
            <span className="admin-sidebar-logo">
              <IconTransfer size={15} />
            </span>
            <div className="admin-brand-text" style={{ display: 'grid', lineHeight: 1.2, minInlineSize: 0 }}>
              <span
                style={{
                  fontSize: 14.5,
                  fontWeight: 600,
                  color: 'var(--adm-sidebar-title)',
                  whiteSpace: 'nowrap'
                }}
              >
                流匣管理平台
              </span>
              <span style={{ fontSize: 11, color: 'var(--adm-sidebar-muted)', whiteSpace: 'nowrap' }}>
                全端运维与数据中心
              </span>
            </div>
          </div>

          <nav className="admin-sidebar-nav">
            {GROUPS.map((group) => (
              <div key={group} style={{ display: 'contents' }}>
                <div className="admin-sidebar-section">{group}</div>
                {TAB_ITEMS.filter((item) => item.group === group).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="admin-nav-btn"
                      title={collapsed ? item.label : undefined}
                      aria-current={activeTab === item.id ? 'page' : undefined}
                      onClick={() => openTab(item.id)}
                    >
                      <Icon size={16} />
                      <span className="admin-nav-label">{item.label}</span>
                      {renderBadge(item.id)}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="admin-sidebar-footer">
            <div className="admin-sidebar-zero-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <IconShield size={14} />
                <span>零落盘实时保护</span>
              </div>
              <span style={{ fontSize: 11.5, opacity: 0.78 }}>传输与导出均不保存至服务器</span>
            </div>
            <button
              type="button"
              className="admin-nav-btn"
              title={collapsed ? '退出登录' : undefined}
              onClick={() => void handleLogout()}
            >
              <IconLogOut size={16} />
              <span className="admin-sidebar-foot-text">退出当前登录</span>
            </button>
          </div>
        </aside>

        <div className="admin-workspace">
          <header className="admin-topbar">
            <div className="admin-topbar-left">
              <button
                type="button"
                className="admin-icon-btn admin-sidebar-toggle-btn"
                aria-label={collapsed ? '展开左侧菜单' : '收起左侧菜单'}
                title={collapsed ? '展开左侧菜单' : '收起左侧菜单'}
                onClick={() => setCollapsed((v) => !v)}
              >
                <IconSidebarToggle size={16} />
              </button>
              <div className="admin-breadcrumb">
                <span>{currentMeta.group}</span>
                <span>/</span>
                <strong>{currentMeta.label}</strong>
              </div>
            </div>

            <div className="admin-topbar-right">
              <div className="admin-live-pill" role="status" aria-live="polite">
                <button
                  type="button"
                  className="admin-live-pill-btn"
                  title={live.paused ? '点击恢复全站数据实时自动同步' : '点击暂停实时自动同步'}
                  onClick={live.togglePaused}
                >
                  <span
                    className="admin-live-dot"
                    data-paused={live.paused || !live.connected ? 'true' : 'false'}
                  />
                  <span>{live.paused ? '已暂停' : live.connected ? '实时推送' : '自动同步'}</span>
                  <span className="admin-live-pill-sep" aria-hidden="true">·</span>
                  <span className="tabular">{syncAgoLabel}</span>
                </button>
                <button
                  type="button"
                  className="admin-live-pill-refresh"
                  aria-label="立即同步全部实时数据"
                  title="立即同步全部实时数据"
                  onClick={live.refreshNow}
                >
                  <IconRefresh size={13} className={live.syncing ? 'admin-spin' : undefined} />
                </button>
              </div>

              <button
                type="button"
                className="admin-search-trigger"
                onClick={() => setCmdOpen(true)}
              >
                <IconSearch size={14} />
                <span>搜索功能、菜单或操作...</span>
                <kbd className="admin-kbd">Ctrl K</kbd>
              </button>

              <div ref={notifRef} className="admin-notif-wrap">
                <button
                  type="button"
                  className="admin-icon-btn"
                  aria-label="打开消息通知"
                  aria-expanded={notifOpen}
                  onClick={() => setNotifOpen((v) => !v)}
                >
                  <IconBell size={16} />
                  {alertCount > 0 && <span className="admin-notif-count">{Math.min(99, alertCount)}</span>}
                </button>

                {notifOpen && (
                  <div className="admin-notif-popover" role="region" aria-label="系统通知与待办">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 14 }}>系统消息与待办</strong>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ minBlockSize: 26, padding: '0 8px', fontSize: 12 }}
                        onClick={() => openTab('checkup')}
                      >
                        去体检
                      </button>
                    </div>

                    <div className="admin-feed-list">
                      <button type="button" className="admin-feed-row" onClick={() => openTab('devices')}>
                        <div style={{ display: 'grid', gap: 2 }}>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>当前全端在线设备</span>
                          <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                            安卓端 {live.onlineSummary.androidOnline} 台 · 网页端 {live.onlineSummary.desktopOnline + live.onlineSummary.mobileOnline} 台
                          </span>
                        </div>
                        <span className={`badge ${totalOnline > 0 ? 'badge-success' : ''}`}>{totalOnline}</span>
                      </button>

                      <button type="button" className="admin-feed-row" onClick={() => openTab('feedback')}>
                        <div style={{ display: 'grid', gap: 2 }}>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>待处理用户反馈工单</span>
                          <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                            {openFeedback > 0 ? `当前有 ${openFeedback} 条用户建议或报障待处理` : '所有用户反馈已处理完毕'}
                          </span>
                        </div>
                        <span className={`badge ${openFeedback > 0 ? 'badge-danger' : 'badge-success'}`}>
                          {openFeedback}
                        </span>
                      </button>

                      <button type="button" className="admin-feed-row" onClick={() => openTab('crashes')}>
                        <div style={{ display: 'grid', gap: 2 }}>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>待处理客户端诊断工单</span>
                          <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                            {openDiagnostics > 0 ? `当前有 ${openDiagnostics} 条待排查` : '运行平稳，暂无待处理异常'}
                          </span>
                        </div>
                        <span className={`badge ${openDiagnostics > 0 ? 'badge-danger' : 'badge-success'}`}>
                          {openDiagnostics}
                        </span>
                      </button>

                      {live.recentAnnouncements.slice(0, 4).map((ann) => (
                        <button
                          key={ann.id}
                          type="button"
                          className="admin-feed-row"
                          onClick={() => openTab('announcements')}
                        >
                          <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                            <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {ann.title}
                            </span>
                            <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                              {ann.enabled ? '正在官网与客户端展示' : '已下线存档'}
                            </span>
                          </div>
                          <span className="badge">{ann.enabled ? '生效中' : '已下线'}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="admin-icon-btn"
                aria-label="切换全屏显示"
                title="切换全屏显示"
                onClick={toggleFullscreen}
              >
                <IconMaximize size={15} />
              </button>

              <button
                type="button"
                className="admin-icon-btn"
                aria-label="切换高定配色与布局"
                title="切换高定配色与布局"
                onClick={() => setDrawerOpen(true)}
              >
                <IconPalette size={15} />
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm admin-topbar-link-btn"
                onClick={() => goPublic('/transfer')}
              >
                网页互传
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm admin-topbar-link-btn"
                onClick={() => goPublic('/')}
              >
                返回官网
              </button>

              <button
                type="button"
                className="admin-user-chip"
                title="修改账号与安全设置"
                onClick={() => openTab('account')}
              >
                <span className="admin-user-avatar" aria-hidden="true">{avatarGlyph}</span>
                <span>{adminUser}</span>
              </button>
            </div>
          </header>

          {prefs.showTabsBar && (
            <div className="admin-tabs-bar" aria-label="已打开的工作区页签">
              <div className="admin-tabs-scroll" role="tablist">
                {openTabs.map((tabId) => {
                  const meta = TAB_ITEMS.find((t) => t.id === tabId);
                  if (!meta) return null;
                  const active = tabId === activeTab;
                  return (
                    <div
                      key={tabId}
                      role="presentation"
                      className="admin-work-tab-wrap"
                      data-active={active ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className="admin-work-tab"
                        onClick={() => setActiveTab(tabId)}
                      >
                        {meta.shortLabel}
                      </button>
                      {openTabs.length > 1 && (
                        <button
                          type="button"
                          className="admin-work-tab-close"
                          aria-label={`关闭 ${meta.shortLabel}`}
                          onClick={() => closeTab(tabId)}
                        >
                          <IconClose size={11} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {openTabs.length > 1 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ minBlockSize: 28, padding: '0 8px', fontSize: 12 }}
                  onClick={closeOtherTabs}
                >
                  关闭其他
                </button>
              )}
            </div>
          )}

          <main className="admin-main">
            {openTabs.map((tabId) => {
              const isActive = tabId === activeTab;
              return (
                <div
                  key={tabId}
                  hidden={!isActive}
                  className={isActive ? 'admin-view-enter' : undefined}
                >
                  {tabId === 'dashboard' && (
                    <DashboardPanel
                      adminUser={adminUser}
                      onJumpTab={openTab}
                      onOpenTransfer={() => goPublic('/transfer')}
                    />
                  )}
                  {tabId === 'devices' && <OnlineDevicesPanel />}
                  {tabId === 'analytics' && <AnalyticsPanel />}
                  {tabId === 'crashes' && <CrashesPanel />}
                  {tabId === 'feedback' && <FeedbackPanel />}
                  {tabId === 'announcements' && <AnnouncementsPanel />}
                  {tabId === 'releases' && <ReleasesPanel />}
                  {tabId === 'resources' && <ResourcesPanel />}
                  {tabId === 'cloud' && <CloudConfigPanel />}
                  {tabId === 'security' && <SecurityOpsPanel />}
                  {tabId === 'checkup' && <HealthCheckupPanel onJumpTab={openTab} />}
                  {tabId === 'account' && (
                    <AccountSecurityPanel
                      currentUsername={adminUser}
                      onUsernameUpdated={(next) => onSetAdminUser(next)}
                    />
                  )}
                </div>
              );
            })}
          </main>
        </div>

        <AdminCommandPalette open={cmdOpen} entries={commandEntries} onClose={() => setCmdOpen(false)} />
        <AdminAppearanceDrawer
          open={drawerOpen}
          prefs={prefs}
          onChange={updatePrefs}
          onClose={() => setDrawerOpen(false)}
        />
      </div>
    </AdminThemeProvider>
  );
}
