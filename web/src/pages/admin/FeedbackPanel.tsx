import { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatLocalTime, type FeedbackItemInfo } from '../../api/client';
import { IconBell, IconTrash } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';
import { AdminSlideDrawer, AnimatedNumber } from './AdminWidgets';

const CATEGORY_LABEL: Record<string, string> = {
  bug: '问题反馈',
  feature: '功能建议',
  experience: '体验优化',
  other: '其他咨询'
};

const STATUS_LABEL: Record<string, string> = {
  open: '待处理',
  reviewing: '跟进中',
  resolved: '已解决',
  closed: '已关闭'
};

export function FeedbackPanel() {
  const live = useAdminLive();
  const [items, setItems] = useState<FeedbackItemInfo[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'reviewing' | 'resolved' | 'closed'>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<FeedbackItemInfo | null>(null);
  const [editStatus, setEditStatus] = useState('reviewing');
  const [editReply, setEditReply] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const seqRef = useRef(0);

  const loadList = (silent = false) => {
    const seq = ++seqRef.current;
    if (!silent) setError('');
    api
      .adminListFeedback(statusFilter, 200)
      .then((res) => {
        if (seq !== seqRef.current) return;
        setItems(res.items || []);
        setError('');
      })
      .catch((err) => {
        if (seq !== seqRef.current || silent) return;
        setError(err instanceof Error ? err.message : '加载用户反馈工单失败');
      });
  };

  useEffect(() => {
    loadList(false);
  }, [statusFilter]);

  useEffect(() => {
    if (live.ticks.feedback > 0) loadList(true);
  }, [live.ticks.feedback]);

  const counts = useMemo(() => {
    let open = 0;
    let reviewing = 0;
    let resolved = 0;
    for (const it of items) {
      if (it.status === 'open') open++;
      else if (it.status === 'reviewing') reviewing++;
      else if (it.status === 'resolved') resolved++;
    }
    return { total: items.length, open, reviewing, resolved };
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) =>
      [it.content, it.contact, it.deviceModel, it.province, it.ip, it.adminReply]
        .filter(Boolean)
        .some((v) => v.toLowerCase().includes(q))
    );
  }, [items, query]);

  const openDetail = (it: FeedbackItemInfo) => {
    setSelected(it);
    setEditStatus(it.status || 'reviewing');
    setEditReply(it.adminReply || '');
  };

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await api.adminUpdateFeedback(selected.id, {
        status: editStatus,
        adminReply: editReply.trim()
      });
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      setSelected(updated);
      setNotice(`已更新反馈工单 #${updated.id} 的处理进度`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存处理结果失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm(`确认永久删除反馈工单 #${id} 吗？`)) return;
    setError('');
    setNotice('');
    try {
      await api.adminDeleteFeedback(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
      if (selected?.id === id) setSelected(null);
      setNotice(`已删除工单 #${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除工单失败');
    }
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconBell size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">用户反馈工单中心</h1>
            <p className="admin-hero-sub">
              统一接收官网与安卓端主动提交的故障反馈和功能建议，支持实时推送提醒与处理记录归档
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadList(false)}>
            立即同步
          </button>
        </div>
      </header>

      {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}

      <div className="admin-kpi-grid" role="region" aria-label="反馈工单汇总">
        <article className="admin-kpi-card">
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>当前列表总数</span></div>
            <div className="admin-kpi-value"><AnimatedNumber value={counts.total} suffix=" 条" /></div>
            <div className="admin-kpi-sub">含网页端与安卓端全部渠道</div>
          </div>
        </article>
        <article className="admin-kpi-card">
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>待处理工单</span></div>
            <div className="admin-kpi-value"><AnimatedNumber value={counts.open} suffix=" 条" /></div>
            <div className="admin-kpi-sub">新提交尚未确认跟进</div>
          </div>
        </article>
        <article className="admin-kpi-card">
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>正在跟进中</span></div>
            <div className="admin-kpi-value"><AnimatedNumber value={counts.reviewing} suffix=" 条" /></div>
            <div className="admin-kpi-sub">排期开发或排查中</div>
          </div>
        </article>
        <article className="admin-kpi-card">
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>已解决归档</span></div>
            <div className="admin-kpi-value"><AnimatedNumber value={counts.resolved} suffix=" 条" /></div>
            <div className="admin-kpi-sub">已在版本更新中修复落地</div>
          </div>
        </article>
      </div>

      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(
              [
                ['all', '全部状态'],
                ['open', '待处理'],
                ['reviewing', '跟进中'],
                ['resolved', '已解决'],
                ['closed', '已关闭']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn btn-sm ${statusFilter === k ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setStatusFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="input"
            style={{ inlineSize: 240, maxInlineSize: '100%' }}
            placeholder="搜索反馈正文、机型或省市..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div tabIndex={0} role="region" aria-label="用户反馈列表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">编号与分类</th>
                <th scope="col">反馈内容</th>
                <th scope="col">来源终端与地区</th>
                <th scope="col">状态</th>
                <th scope="col">提交时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((it) => (
                <tr key={it.id} style={{ cursor: 'pointer' }} onClick={() => openDetail(it)}>
                  <th data-label="编号与分类">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>#{it.id}</span>
                      <span className={`badge ${it.category === 'bug' ? 'badge-danger' : ''}`}>
                        {CATEGORY_LABEL[it.category] || it.category}
                      </span>
                    </div>
                  </th>
                  <td data-label="反馈内容">
                    <div style={{ fontSize: 13, color: 'var(--adm-ink)', maxInlineSize: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.content}
                    </div>
                    {it.adminReply && (
                      <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', marginBlockStart: 2 }}>
                        处理备注：{it.adminReply}
                      </div>
                    )}
                  </td>
                  <td data-label="来源终端与地区">
                    <div style={{ fontSize: 12.5 }}>{it.deviceModel || it.clientType}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                      {it.province || '解析中'}{it.appVersion ? ` · ${it.appVersion}` : ''}
                    </div>
                  </td>
                  <td data-label="状态">
                    <span
                      className={`badge ${
                        it.status === 'resolved'
                          ? 'badge-success'
                          : it.status === 'open'
                            ? 'badge-warning'
                            : ''
                      }`}
                    >
                      {STATUS_LABEL[it.status] || it.status}
                    </span>
                  </td>
                  <td data-label="提交时间" className="mono" style={{ fontSize: 12 }}>
                    {formatLocalTime(it.createdAt).slice(5)}
                  </td>
                  <td data-label="操作" onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openDetail(it)}>
                        处理
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`删除反馈 #${it.id}`}
                        onClick={() => void handleDelete(it.id)}
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: 36, textAlign: 'center', color: 'var(--adm-ink-3)' }}>
                    当前筛选条件下暂无用户反馈工单
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <AdminSlideDrawer
        open={Boolean(selected)}
        title={selected ? `处理用户反馈工单 #${selected.id}` : '工单详情'}
        subtitle={
          selected
            ? `${CATEGORY_LABEL[selected.category] || selected.category} · ${selected.province || '未知地区'} · ${selected.ip || ''}`
            : undefined
        }
        onClose={() => setSelected(null)}
        footer={
          selected ? (
            <>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void handleDelete(selected.id)}
              >
                删除工单
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中...' : '保存处理进度'}
              </button>
            </>
          ) : undefined
        }
      >
        {selected && (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ padding: 14, borderRadius: 10, background: 'var(--adm-surface-soft)', border: '1px solid var(--adm-border)', lineHeight: 1.7, whiteSpace: 'pre-wrap', fontSize: 13.5 }}>
              {selected.content}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
              {[
                ['联系方式', selected.contact || '用户未填写'],
                ['设备与环境', `${selected.deviceModel || selected.clientType} (${selected.appVersion || '—'})`],
                ['来源地址', `${selected.ip || '—'} · ${selected.province || '解析中'}`],
                ['提交时间', formatLocalTime(selected.createdAt)]
              ].map(([k, v]) => (
                <div key={k} style={{ padding: '9px 11px', borderRadius: 8, background: 'var(--adm-surface-soft)', border: '1px solid var(--adm-border)' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{k}</div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBlockStart: 2, overflowWrap: 'anywhere' }}>{v}</div>
                </div>
              ))}
            </div>

            <div className="field-group">
              <label htmlFor="fb-edit-status">工单处理状态</label>
              <select
                id="fb-edit-status"
                className="input"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
              >
                <option value="open">待处理</option>
                <option value="reviewing">跟进中</option>
                <option value="resolved">已解决</option>
                <option value="closed">已关闭</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="fb-edit-reply">开发者处理备注 / 回复记录</label>
              <textarea
                id="fb-edit-reply"
                className="input"
                rows={4}
                maxLength={500}
                placeholder="记录定位结论、计划上线版本号或处理说明..."
                value={editReply}
                onChange={(e) => setEditReply(e.target.value)}
              />
            </div>
          </div>
        )}
      </AdminSlideDrawer>
    </div>
  );
}
