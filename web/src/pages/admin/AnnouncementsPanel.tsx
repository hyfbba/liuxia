import { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatLocalTime, type AnnouncementInfo } from '../../api/client';
import { IconBell } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';

const LEVEL_META = {
  info: { label: '常规通知', cls: 'badge-accent', bg: '#f3f2ee', border: '#d4d1c7', fg: '#18181b' },
  warning: { label: '重要提醒', cls: 'badge-warning', bg: '#faf4ea', border: '#e6cfa8', fg: '#9a6523' },
  urgent: { label: '紧急维护', cls: 'badge-danger', bg: '#fdf2f2', border: '#f5c6c6', fg: '#b91c1c' }
};

const QUICK_TEMPLATES: Array<{
  name: string;
  level: 'info' | 'warning' | 'urgent';
  title: string;
  content: string;
}> = [
  {
    name: '新版本发布',
    level: 'info',
    title: '流匣新版正式上线，千兆局域网极速直传更稳定',
    content: '推荐升级至最新官方版本，已优化大文件分片直传速度与双端扫码配对体验，点击官网下载即可覆盖安装。'
  },
  {
    name: '传输提速提示',
    level: 'warning',
    title: '同网极速互传建议连接 5 千兆高速无线频段',
    content: '电脑与手机处于同一局域网时文件点对点直传，不经过服务器、零流量消耗；关闭路由器客户端隔离即可跑满千兆内网速率。'
  },
  {
    name: '系统维护公告',
    level: 'urgent',
    title: '服务端例行安全升级通知（不影响局域网直传）',
    content: '系统将于今晚进行短时例行维护，跨网中继服务可能短暂停顿 1 分钟，同局域网设备互传与本地文档工具全程不受影响。'
  }
];

export function AnnouncementsPanel() {
  const live = useAdminLive();
  const [list, setList] = useState<AnnouncementInfo[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [level, setLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [targetVersion, setTargetVersion] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'offline'>('all');
  const [busy, setBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [tip, setTip] = useState('');
  const [error, setError] = useState('');
  const formCardRef = useRef<HTMLElement | null>(null);

  const load = (silent = false) => {
    api
      .adminListAnnouncements()
      .then((res) => setList(res.announcements || []))
      .catch((e) => {
        if (!silent) setError(e instanceof Error ? e.message : '读取公告失败');
      });
  };

  useEffect(() => {
    load(false);
  }, []);

  useEffect(() => {
    if (live.ticks.announcements === 0) return;
    load(true);
  }, [live.ticks.announcements]);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setContent('');
    setLevel('info');
    setTargetVersion('');
  };

  const handleEdit = (item: AnnouncementInfo) => {
    setEditingId(item.id);
    setTitle(item.title);
    setContent(item.content);
    setLevel(item.level);
    setTargetVersion(item.targetVersion || '');
    setTip('');
    setError('');
    formCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTip('');
    setError('');
    setBusy(true);
    try {
      if (editingId !== null) {
        const existing = list.find((a) => a.id === editingId);
        await api.adminUpdateAnnouncement(editingId, {
          title: title.trim(),
          content: content.trim(),
          level,
          targetVersion: targetVersion.trim(),
          enabled: existing?.enabled ?? true
        });
        setTip('公告内容已更新，并已秒级实时同步至全部在线网页与安卓客户端');
      } else {
        await api.adminCreateAnnouncement({
          title: title.trim(),
          content: content.trim(),
          level,
          targetVersion: targetVersion.trim(),
          enabled: true
        });
        setTip('公告已发布，并已通过实时长连接秒级推送至全部在线网页与安卓客户端（无需刷新或重启）');
      }
      resetForm();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存公告失败');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (item: AnnouncementInfo) => {
    setRowBusyId(item.id);
    setError('');
    setTip('');
    try {
      await api.adminUpdateAnnouncement(item.id, {
        title: item.title,
        content: item.content,
        level: item.level,
        targetVersion: item.targetVersion,
        enabled: !item.enabled
      });
      setTip(`已${!item.enabled ? '重新上线' : '下线停用'}公告「${item.title}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新公告状态失败');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleDelete = async (item: AnnouncementInfo) => {
    if (!window.confirm(`确认删除公告「${item.title}」吗？`)) return;
    setRowBusyId(item.id);
    setError('');
    setTip('');
    try {
      await api.adminDeleteAnnouncement(item.id);
      if (editingId === item.id) resetForm();
      setTip(`已删除公告「${item.title}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除公告失败');
    } finally {
      setRowBusyId(null);
    }
  };

  const activeCount = list.filter((a) => a.enabled).length;
  const filteredList = useMemo(() => {
    if (statusFilter === 'active') return list.filter((a) => a.enabled);
    if (statusFilter === 'offline') return list.filter((a) => !a.enabled);
    return list;
  }, [list, statusFilter]);

  const previewMeta = LEVEL_META[level] || LEVEL_META.info;
  const previewTitle = title.trim() || '（输入标题后在此处实时预览效果）';
  const previewContent = content.trim() || '在此输入公告正文，右侧将同步展示官网顶部横幅与安卓客户端通知卡片的真实排版。';

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconBell size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">全局公告与双端实时通知</h1>
            <p className="admin-hero-sub">
              内置常用场景模板与双端实时排版预览，发布后官网顶部横幅与安卓客户端即刻拉取生效
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">
            展示中 {activeCount} / 共 {list.length} 条
          </span>
        </div>
      </header>

      {tip && <div className="notice-banner notice-banner-success">{tip}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      {/* Form + Dual-End Live Preview Split */}
      <div className="admin-workbench-grid">
        <section ref={formCardRef} className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">{editingId !== null ? `编辑公告 #${editingId}` : '发布新公告'}</h2>
              <p className="admin-card-sub">支持套用快捷模板，保存后无需重启服务即可同步两端</p>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {QUICK_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setTitle(tpl.title);
                    setContent(tpl.content);
                    setLevel(tpl.level);
                  }}
                >
                  套用：{tpl.name}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 12 }}>
              <div className="field">
                <label htmlFor="ann-title">公告标题</label>
                <input
                  id="ann-title"
                  className="input"
                  required
                  placeholder="例如：流匣新版正式发布，局域网传速再升级"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="ann-level">紧急等级</label>
                <select
                  id="ann-level"
                  className="select"
                  value={level}
                  onChange={(e) => setLevel(e.target.value as 'info' | 'warning' | 'urgent')}
                >
                  <option value="info">常规通知（中性石色）</option>
                  <option value="warning">重要提醒（暖琥珀）</option>
                  <option value="urgent">紧急维护（警示红）</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ann-ver">目标版本（选填）</label>
                <input
                  id="ann-ver"
                  className="input"
                  placeholder="留空对全部版本与网页生效"
                  value={targetVersion}
                  onChange={(e) => setTargetVersion(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="ann-content">公告正文</label>
              <textarea
                id="ann-content"
                className="textarea"
                rows={4}
                required
                placeholder="输入清晰简洁的中文说明内容..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '保存中...' : editingId !== null ? '保存修改' : '立即发布公告'}
              </button>
              {editingId !== null && (
                <button type="button" className="btn btn-secondary" onClick={resetForm}>
                  取消编辑
                </button>
              )}
            </div>
          </form>
        </section>

        {/* Live Dual-End Preview Panel */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">双端展示实时预览</h2>
              <p className="admin-card-sub">随编辑内容同步刷新</p>
            </div>
            <span className="admin-card-pill">{previewMeta.label}</span>
          </div>

          <div style={{ display: 'grid', gap: 16 }}>
            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--adm-ink-2)' }}>官网顶部精装通告条预览</span>
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: '#ffffff',
                  border: `1px solid ${previewMeta.border}`,
                  boxShadow: '0 2px 10px rgba(17, 18, 21, 0.05)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap'
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 9px',
                    borderRadius: 999,
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: previewMeta.bg,
                    color: previewMeta.fg
                  }}
                >
                  <span style={{ inlineSize: 6, blockSize: 6, borderRadius: '50%', background: previewMeta.fg }} />
                  {previewMeta.label}
                </span>
                <strong style={{ fontSize: 13, color: 'var(--adm-ink)' }}>{previewTitle}</strong>
                <span style={{ fontSize: 12.5, color: 'var(--adm-ink-2)', flex: 1, minInlineSize: 120 }}>
                  {previewContent}
                </span>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--adm-accent)' }}>查看全文</span>
              </div>
            </div>

            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--adm-ink-2)' }}>安卓客户端实时弹窗卡片预览</span>
              <div
                style={{
                  borderRadius: 22,
                  overflow: 'hidden',
                  background: '#ffffff',
                  border: '1px solid var(--adm-border)',
                  boxShadow: '0 10px 28px rgba(17, 18, 21, 0.08)'
                }}
              >
                <div
                  style={{
                    padding: '13px 16px',
                    background: previewMeta.bg,
                    borderBlockEnd: `1px solid ${previewMeta.border}`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 700, color: previewMeta.fg }}>{previewMeta.label}</span>
                  <span style={{ fontSize: 11, color: 'var(--adm-ink-3)' }}>
                    {targetVersion.trim() ? `定向版本 ${targetVersion.trim().replace(/^v/i, '')}` : '全端秒级直达'}
                  </span>
                </div>
                <div style={{ padding: '14px 16px', display: 'grid', gap: 8 }}>
                  <strong style={{ fontSize: 14.5, color: 'var(--adm-ink)' }}>{previewTitle}</strong>
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--adm-ink-2)', lineHeight: 1.65 }}>
                    {previewContent}
                  </p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginBlockStart: 4 }}>
                    <span
                      style={{
                        padding: '5px 14px',
                        borderRadius: 999,
                        background: '#111215',
                        color: '#ffffff',
                        fontSize: 11.5,
                        fontWeight: 600
                      }}
                    >
                      我知道了
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Published Announcements List with Filter */}
      <section className="admin-card">
        <div className="admin-card-head">
          <h2 className="admin-card-title">已发布公告列表（{filteredList.length}）</h2>
          <div className="admin-segmented" role="group" aria-label="按展示状态筛选">
            {(
              [
                ['all', `全部 (${list.length})`],
                ['active', `展示中 (${activeCount})`],
                ['offline', `已下线 (${list.length - activeCount})`]
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="admin-segmented-btn"
                aria-pressed={statusFilter === k}
                onClick={() => setStatusFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gap: 10 }}>
          {filteredList.map((item) => {
            const meta = LEVEL_META[item.level] || LEVEL_META.info;
            const isRowBusy = rowBusyId === item.id;
            return (
              <div
                key={item.id}
                style={{
                  padding: '15px 18px',
                  borderRadius: 10,
                  background: 'var(--adm-surface-soft)',
                  border: '1px solid var(--adm-border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 16,
                  flexWrap: 'wrap'
                }}
              >
                <div style={{ display: 'grid', gap: 6, flex: 1, minInlineSize: 220 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className={`badge ${meta.cls}`}>{meta.label}</span>
                    <span className={`badge ${item.enabled ? 'badge-success' : ''}`}>
                      {item.enabled ? '正在展示' : '已下线'}
                    </span>
                    {item.targetVersion && <span className="badge">限定版本 {item.targetVersion}</span>}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--adm-ink)' }}>{item.title}</div>
                  <p style={{ margin: 0, fontSize: 13.5, color: 'var(--adm-ink-2)' }}>{item.content}</p>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                    更新于 {formatLocalTime(item.updatedAt)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={isRowBusy} onClick={() => handleEdit(item)}>
                    编辑
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={isRowBusy} onClick={() => void handleToggle(item)}>
                    {item.enabled ? '下线停用' : '重新上线'}
                  </button>
                  <button type="button" className="btn btn-danger btn-sm" disabled={isRowBusy} onClick={() => void handleDelete(item)}>
                    删除
                  </button>
                </div>
              </div>
            );
          })}
          {filteredList.length === 0 && <div className="admin-empty-state">暂无符合筛选条件的全局公告</div>}
        </div>
      </section>
    </div>
  );
}
