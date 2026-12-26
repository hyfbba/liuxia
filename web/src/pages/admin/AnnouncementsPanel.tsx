import { useEffect, useState } from 'react';
import { api, formatLocalTime, type AnnouncementInfo } from '../../api/client';

const LEVEL_META = {
  info: { label: '常规通知', cls: 'badge-accent' },
  warning: { label: '重要提醒', cls: 'badge-warning' },
  urgent: { label: '紧急维护', cls: 'badge-danger' }
};

export function AnnouncementsPanel() {
  const [list, setList] = useState<AnnouncementInfo[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [level, setLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [targetVersion, setTargetVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [tip, setTip] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api
      .adminListAnnouncements()
      .then((res) => setList(res.announcements || []))
      .catch((e) => setError(e instanceof Error ? e.message : '读取公告失败'));
  };

  useEffect(() => {
    load();
  }, []);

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
        setTip('公告内容已更新并实时生效');
      } else {
        await api.adminCreateAnnouncement({
          title: title.trim(),
          content: content.trim(),
          level,
          targetVersion: targetVersion.trim(),
          enabled: true
        });
        setTip('公告已发布，官网与安卓客户端实时同步生效');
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

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>全局公告与客户端通知</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          发布版本更新提醒、局域网使用贴士或服务维护通告，官网顶部与安卓端「我的」页实时拉取展示
        </p>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 17, marginBlockEnd: 14 }}>
          {editingId !== null ? `编辑公告 #${editingId}` : '发布新公告'}
        </h2>
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="ann-title">公告标题</label>
              <input
                id="ann-title"
                className="input"
                required
                placeholder="例如：流匣 v1.3.0 正式发布"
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
                <option value="info">常规通知（中性）</option>
                <option value="warning">重要提醒（琥珀）</option>
                <option value="urgent">紧急维护（红）</option>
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
              rows={3}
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
          {tip && <div className="notice-banner notice-banner-success">{tip}</div>}
          {error && <div className="notice-banner notice-banner-danger">{error}</div>}
        </form>
      </section>

      <section style={{ display: 'grid', gap: 12 }}>
        <h2 style={{ fontSize: 17 }}>已发布公告列表（{list.length}）</h2>
        {list.map((item) => {
          const meta = LEVEL_META[item.level] || LEVEL_META.info;
          const isRowBusy = rowBusyId === item.id;
          return (
            <div key={item.id} className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ display: 'grid', gap: 6, flex: 1, minInlineSize: 220 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={`badge ${meta.cls}`}>{meta.label}</span>
                  <span className={`badge ${item.enabled ? 'badge-success' : ''}`}>
                    {item.enabled ? '正在展示' : '已下线'}
                  </span>
                  {item.targetVersion && <span className="badge">限定 v{item.targetVersion}</span>}
                </div>
                <div style={{ fontSize: 16, fontWeight: 600 }}>{item.title}</div>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-secondary)' }}>{item.content}</p>
                <div className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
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
        {list.length === 0 && (
          <div className="panel" style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 28 }}>
            当前尚未发布任何全局公告
          </div>
        )}
      </section>
    </div>
  );
}
