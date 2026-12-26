import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, formatLocalTime, type AnalyticsOverview } from '../../api/client';

const DONUT_COLORS = ['#0a0a0a', '#52525b', '#15803d', '#a1a1aa', '#d4d4d8'];

const EVENT_LABELS: Record<string, string> = {
  web_visit: '官网/网页访问',
  apk_download: '安装包下载',
  signal_connect: '局域网互传建连',
  relay_connect: '跨网加密转发',
  app_launch: '安卓启动检查',
  diagnostic_upload: '诊断日志上传'
};

const CLIENT_LABELS: Record<string, string> = {
  android: '安卓客户端',
  mobile: '手机网页端',
  desktop: '电脑网页端'
};

type CleanupMode = 'all' | 'older_7' | 'older_30' | 'ip';

export function AnalyticsPanel() {
  const [days, setDays] = useState<number>(14);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<string>('');
  const [searchIp, setSearchIp] = useState('');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>('all');
  const [targetIp, setTargetIp] = useState('');
  const [clearGeoCache, setClearGeoCache] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dialogError, setDialogError] = useState('');

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const dialogTitleId = useId();
  const clearGeoSwitchId = useId();
  const targetIpInputId = useId();

  const load = (d = days, prov = selectedProvince) => {
    setLoading(true);
    setError('');
    api
      .adminAnalytics(d, prov)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : '加载用户与地域数据失败'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(days, selectedProvince);
  }, [days, selectedProvince]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (clearDialogOpen && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!clearDialogOpen && el.open) {
      el.close();
    }
  }, [clearDialogOpen]);

  const distinctRecentIps = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of data?.recentVisits || []) {
      if (v.ip && !seen.has(v.ip)) {
        seen.add(v.ip);
        out.push(v.ip);
        if (out.length >= 6) break;
      }
    }
    return out;
  }, [data]);

  const filteredVisits = useMemo(() => {
    const list = data?.recentVisits || [];
    const q = searchIp.trim().toLowerCase();
    return list.filter((v) => {
      if (selectedProvince && v.province !== selectedProvince) return false;
      if (!q) return true;
      return (
        v.ip.toLowerCase().includes(q) ||
        v.province.toLowerCase().includes(q) ||
        v.city.toLowerCase().includes(q) ||
        v.isp.toLowerCase().includes(q)
      );
    });
  }, [data, selectedProvince, searchIp]);

  const openClearDialog = (presetMode: CleanupMode = 'all', presetIp = '') => {
    setCleanupMode(presetMode);
    setTargetIp(presetIp || (presetMode === 'ip' ? distinctRecentIps[0] || '' : ''));
    setClearGeoCache(false);
    setDialogError('');
    setError('');
    setClearDialogOpen(true);
  };

  const handleDeleteSingle = async (id: number) => {
    if (!window.confirm(`确认删除访问记录 #${id} 吗？`)) return;
    setDeletingId(id);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteVisit(id);
      setNotice(`已删除访问记录 #${id}`);
      load(days, selectedProvince);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除访问记录失败');
    } finally {
      setDeletingId(null);
    }
  };

  const handleConfirmClear = async () => {
    if (cleanupMode === 'ip' && !targetIp.trim()) {
      setDialogError('请先填写或选择一个要清理的 IP 地址');
      return;
    }
    setClearing(true);
    setDialogError('');
    setError('');
    setNotice('');
    try {
      const payload =
        cleanupMode === 'older_7'
          ? { mode: 'older_than' as const, olderThanDays: 7, clearGeoCache }
          : cleanupMode === 'older_30'
            ? { mode: 'older_than' as const, olderThanDays: 30, clearGeoCache }
            : cleanupMode === 'ip'
              ? { mode: 'ip' as const, ip: targetIp.trim(), clearGeoCache }
              : { mode: 'all' as const, clearGeoCache };
      const res = await api.adminClearAnalytics(payload);
      setClearDialogOpen(false);
      const nextProv = cleanupMode === 'all' ? '' : selectedProvince;
      if (cleanupMode === 'all') {
        setSelectedProvince('');
        setSearchIp('');
      }
      setNotice(
        res.deleted > 0
          ? `已成功清理 ${res.deleted} 条访问与 IP 记录${clearGeoCache ? '（并刷新归属地缓存）' : ''}`
          : '没有符合条件的记录需要清理'
      );
      load(days, nextProv);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '清理访问记录失败');
    } finally {
      setClearing(false);
    }
  };

  const isPointerOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>) => {
    const el = dialogRef.current;
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const trend = data?.dailyTrend || [];
  const maxTrendVal = Math.max(1, ...trend.map((p) => Math.max(p.uniqueVisitors, p.totalEvents)));
  const maxProvUV = Math.max(1, ...(data?.provinceStats || []).map((p) => p.uniqueVisitors));

  const clientTotal = Math.max(
    1,
    (data?.clientStats || []).reduce((acc, item) => acc + item.count, 0)
  );

  const donutSegments = useMemo(() => {
    const stats = data?.clientStats || [];
    const radius = 50;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    return stats.map((item, idx) => {
      const ratio = item.count / clientTotal;
      const dash = ratio * circumference;
      const seg = {
        ...item,
        color: DONUT_COLORS[idx % DONUT_COLORS.length],
        dash,
        gap: circumference - dash,
        offset: -offset,
        pct: Math.round(ratio * 1000) / 10
      };
      offset += dash;
      return seg;
    });
  }, [data, clientTotal]);

  const activeHoverPoint = hoverIdx !== null && trend[hoverIdx] ? trend[hoverIdx] : trend[trend.length - 1];

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22 }}>用户统计与全国地域分布</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            实时统计累计使用人数、终端构成、IP 归属省份/城市分布与每日访问下载趋势
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {[7, 14, 30].map((d) => (
            <button
              key={d}
              type="button"
              className={`btn btn-sm ${days === d ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setDays(d)}
            >
              近 {d} 天
            </button>
          ))}
          <button type="button" className="btn btn-outline btn-sm" onClick={() => load(days, selectedProvince)}>
            刷新
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={(data?.summary.totalEvents ?? 0) === 0}
            onClick={() => openClearDialog('all')}
          >
            清理记录
          </button>
        </div>
      </div>

      {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}

      {/* Balanced 3x2 Architectural Hairline KPI Strip */}
      <div className="metric-strip metric-strip-3" role="region" aria-label="用户规模指标">
        <div className="metric-cell">
          <div className="metric-cell-head"><span>累计使用用户（UV）</span></div>
          <div className="metric-cell-value">{data?.summary.totalUniqueUsers ?? 0}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>今日活跃用户（DAU）</span>
            <span className="status-dot status-dot-live" />
          </div>
          <div className="metric-cell-value">{data?.summary.todayUniqueUsers ?? 0}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>近 7 日活跃用户（WAU）</span></div>
          <div className="metric-cell-value">{data?.summary.weekUniqueUsers ?? 0}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>累计访问与使用事件</span></div>
          <div className="metric-cell-value">{data?.summary.totalEvents ?? 0}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>今日访问与操作</span></div>
          <div className="metric-cell-value">{data?.summary.todayEvents ?? 0}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>覆盖省份 / 地区</span></div>
          <div className="metric-cell-value">{data?.summary.provinceCount ?? 0}</div>
        </div>
      </div>

      {/* Visual Chart 1: Architectural Monochrome + Emerald Multi-Day Trend */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>近 {days} 日活跃与访问趋势</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              石墨柱体代表总操作量，深绿折线代表独立用户（UV），悬停查看单日明细
            </p>
          </div>
          {activeHoverPoint && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="badge mono">{activeHoverPoint.date}</span>
              <span className="badge badge-success mono">UV {activeHoverPoint.uniqueVisitors}</span>
              <span className="badge mono">总事件 {activeHoverPoint.totalEvents}</span>
              <span className="badge mono">下载 {activeHoverPoint.downloads}</span>
            </div>
          )}
        </div>

        <div style={{ inlineSize: '100%', overflowX: 'auto' }}>
          <svg
            viewBox={`0 0 ${Math.max(560, trend.length * 42)} 204`}
            style={{ width: '100%', minWidth: 520, height: 204, display: 'block' }}
            role="img"
            aria-label="近多日用户活跃趋势图"
          >
            {[0, 0.25, 0.5, 0.75, 1].map((r) => {
              const y = 168 - r * 140;
              return (
                <g key={r}>
                  <line x1={32} y1={y} x2={Math.max(548, trend.length * 42 - 12)} y2={y} stroke="#f0f0f2" />
                  <text x={26} y={y + 4} textAnchor="end" fontSize="10" fill="#71717a">
                    {Math.round(maxTrendVal * r)}
                  </text>
                </g>
              );
            })}

            {trend.map((pt, idx) => {
              const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
              const cx = 44 + idx * step + step * 0.5;
              const barW = Math.min(20, step * 0.46);
              const barH = Math.max(pt.totalEvents > 0 ? 4 : 0, (pt.totalEvents / maxTrendVal) * 140);
              const y = 168 - barH;
              const isHovered = hoverIdx === idx;
              return (
                <g
                  key={pt.date}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoverIdx(idx)}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <rect
                    x={cx - barW / 2}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={4}
                    fill={isHovered ? '#0a0a0a' : 'rgba(24, 24, 27, 0.16)'}
                  />
                  {(trend.length <= 14 || idx % 2 === 0 || idx === trend.length - 1) && (
                    <text x={cx} y={190} textAnchor="middle" fontSize="10" fill="#71717a">
                      {pt.date.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}

            {trend.length > 1 && (
              <polyline
                fill="none"
                stroke="#15803d"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={trend
                  .map((pt, idx) => {
                    const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
                    const cx = 44 + idx * step + step * 0.5;
                    const cy = 168 - (pt.uniqueVisitors / maxTrendVal) * 140;
                    return `${cx},${cy}`;
                  })
                  .join(' ')}
              />
            )}

            {trend.map((pt, idx) => {
              const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
              const cx = 44 + idx * step + step * 0.5;
              const cy = 168 - (pt.uniqueVisitors / maxTrendVal) * 140;
              return (
                <circle
                  key={`dot-${pt.date}`}
                  cx={cx}
                  cy={cy}
                  r={hoverIdx === idx ? 5 : 3.2}
                  fill="#15803d"
                  stroke="#ffffff"
                  strokeWidth="2"
                  style={{ pointerEvents: 'none' }}
                />
              );
            })}
          </svg>
        </div>
      </section>

      {/* Province Ranking + Client Donut & Behavior */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: 18 }}>
        <section className="panel" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15.5 }}>全国各省份用户排行</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                点击任意省份筛选下方 IP 明细
              </p>
            </div>
            {selectedProvince && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedProvince('')}>
                清除筛选
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gap: 8, maxBlockSize: 320, overflowY: 'auto', paddingInlineEnd: 4 }}>
            {(data?.provinceStats || []).map((p, idx) => {
              const pct = Math.max(4, Math.round((p.uniqueVisitors / maxProvUV) * 100));
              const active = selectedProvince === p.province;
              return (
                <button
                  key={p.province}
                  type="button"
                  onClick={() => setSelectedProvince(active ? '' : p.province)}
                  style={{
                    textAlign: 'start',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: `1px solid ${active ? 'var(--ink-primary)' : 'var(--border-hairline)'}`,
                    background: active ? 'var(--surface-console)' : '#ffffff',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: 7
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                    <span style={{ fontWeight: 600 }}>
                      <span className="mono" style={{ color: 'var(--ink-tertiary)', marginInlineEnd: 8 }}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {p.province}
                    </span>
                    <span className="tabular" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                      <strong style={{ color: 'var(--ink-primary)' }}>{p.uniqueVisitors}</strong> 人 · {p.events} 次（{p.sharePercent}%）
                    </span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 5 }}>
                    <div
                      className="progress-fill"
                      style={{
                        width: `${pct}%`,
                        background: idx === 0 ? '#0a0a0a' : '#52525b'
                      }}
                    />
                  </div>
                </button>
              );
            })}
            {!loading && (data?.provinceStats || []).length === 0 && (
              <p style={{ color: 'var(--ink-tertiary)', fontSize: 13, textAlign: 'center', padding: 20 }}>
                暂无地域统计数据，用户访问官网或使用软件后自动实时解析归属地
              </p>
            )}
          </div>
        </section>

        <section className="panel" style={{ display: 'grid', gap: 18, alignContent: 'start' }}>
          <h2 style={{ fontSize: 15.5 }}>终端构成与功能行为占比</h2>

          <div style={{ display: 'flex', alignItems: 'center', gap: 22, flexWrap: 'wrap' }}>
            <svg width="132" height="132" viewBox="0 0 132 132" role="img" aria-label="终端分布环形图">
              <circle cx="66" cy="66" r="50" fill="none" stroke="#f0f0f2" strokeWidth="14" />
              <g transform="rotate(-90 66 66)">
                {donutSegments.map((seg) => (
                  <circle
                    key={seg.key}
                    cx="66"
                    cy="66"
                    r="50"
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="14"
                    strokeDasharray={`${seg.dash} ${seg.gap}`}
                    strokeDashoffset={seg.offset}
                  />
                ))}
              </g>
              <text x="66" y="63" textAnchor="middle" fontSize="18" fontWeight="600" fill="#0a0a0a">
                {data?.summary.totalUniqueUsers ?? 0}
              </text>
              <text x="66" y="80" textAnchor="middle" fontSize="11" fill="#71717a">
                独立用户
              </text>
            </svg>

            <div style={{ display: 'grid', gap: 8, flex: 1, minInlineSize: 140 }}>
              {donutSegments.map((seg) => (
                <div key={seg.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ inlineSize: 9, blockSize: 9, borderRadius: 2, background: seg.color }} />
                    <span>{seg.label}</span>
                  </span>
                  <strong className="tabular">
                    {seg.count}（{seg.pct}%）
                  </strong>
                </div>
              ))}
              {donutSegments.length === 0 && (
                <span style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>等待用户接入...</span>
              )}
            </div>
          </div>

          <div style={{ borderBlockStart: '1px solid var(--border-hairline)', paddingBlockStart: 14, display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>核心行为分布</div>
            {(data?.eventStats || []).map((ev) => {
              const totalEv = Math.max(1, data?.summary.totalEvents ?? 1);
              const pct = Math.max(3, Math.round((ev.count / totalEv) * 100));
              return (
                <div key={ev.key} style={{ display: 'grid', gap: 5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                    <span>{ev.label}</span>
                    <span className="mono" style={{ color: 'var(--ink-secondary)' }}>
                      {ev.count} 次（{pct}%）
                    </span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 5 }}>
                    <div className="progress-fill" style={{ width: `${pct}%`, background: '#18181b' }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Live IP & Province Access Details Table */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 15.5 }}>
            实时访问 IP 与归属地明细（{filteredVisits.length}）
            {selectedProvince ? ` · ${selectedProvince}` : ''}
          </h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="input"
              style={{ inlineSize: 240, maxInlineSize: '100%' }}
              placeholder="搜索 IP、省份、城市或运营商..."
              value={searchIp}
              onChange={(e) => setSearchIp(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={(data?.summary.totalEvents ?? 0) === 0}
              onClick={() => openClearDialog('ip', searchIp.trim())}
            >
              按 IP 清理
            </button>
          </div>
        </div>

        <div tabIndex={0} role="region" aria-label="实时访问 IP 与归属地明细表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>来源 IP</th>
                <th>归属省份 / 城市</th>
                <th>运营商</th>
                <th>终端</th>
                <th>行为事件</th>
                <th>版本</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredVisits.map((v) => (
                <tr key={v.id}>
                  <th className="mono" style={{ fontSize: 12 }}>
                    {formatLocalTime(v.createdAt)}
                  </th>
                  <td data-label="来源 IP" className="mono">
                    {v.ip}
                  </td>
                  <td data-label="归属省份 / 城市">
                    <span className="badge" style={{ marginInlineEnd: 6 }}>
                      {v.province || '解析中'}
                    </span>
                    {v.city && <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>{v.city}</span>}
                  </td>
                  <td data-label="运营商">{v.isp || '—'}</td>
                  <td data-label="终端">{CLIENT_LABELS[v.clientType] || v.clientType}</td>
                  <td data-label="行为事件">{EVENT_LABELS[v.eventType] || v.eventType}</td>
                  <td data-label="版本" className="mono">
                    {v.appVersion ? `v${v.appVersion}` : '网页'}
                  </td>
                  <td data-label="操作">
                    <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        style={{ minBlockSize: 30, padding: '0 10px', fontSize: 12 }}
                        disabled={deletingId === v.id}
                        onClick={() => void handleDeleteSingle(v.id)}
                      >
                        {deletingId === v.id ? '删除中' : '删除'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ minBlockSize: 30, padding: '0 8px', fontSize: 12 }}
                        onClick={() => openClearDialog('ip', v.ip)}
                      >
                        清同 IP
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredVisits.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 26 }}>
                    暂无匹配的访问记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Native Top-Layer Cleanup Confirmation Dialog (with light-dismiss + fallback) */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (dialogRef.current) dialogRef.current.returnValue = '';
          setClearDialogOpen(false);
        }}
        onPointerDown={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype)) {
            pressedOutsideRef.current = isPointerOutsideDialog(e);
          }
        }}
        onPointerUp={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutsideRef.current && isPointerOutsideDialog(e)) {
            setClearDialogOpen(false);
          }
          pressedOutsideRef.current = false;
        }}
      >
        <div className="modal-header">
          <h1 id={dialogTitleId} style={{ fontSize: 18 }}>
            清理访问与 IP 统计记录
          </h1>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
            当前共存储 {data?.summary.totalEvents ?? 0} 条访问事件，清理后不可恢复并会写入后台操作审计。
          </p>
        </div>

        <div className="modal-body">
          <div style={{ display: 'grid', gap: 8 }}>
            {[
              { id: 'all' as CleanupMode, title: '清空全部访问与 IP 记录', desc: '将累计 UV、省份分布与明细表全部重置归零' },
              { id: 'ip' as CleanupMode, title: '按指定 IP 清理全部记录', desc: '适合清除本机或测试环境产生的访问数据' },
              { id: 'older_7' as CleanupMode, title: '清理 7 天前的历史记录', desc: '保留近 7 日活跃数据，仅移除更早的记录' },
              { id: 'older_30' as CleanupMode, title: '清理 30 天前的历史记录', desc: '保留近 30 日数据，回收更早的历史访问明细' }
            ].map((opt) => {
              const selected = cleanupMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCleanupMode(opt.id)}
                  style={{
                    textAlign: 'start',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-sm)',
                    border: `1px solid ${selected ? 'var(--ink-primary)' : 'var(--border-hairline)'}`,
                    background: selected ? 'var(--surface-console)' : '#ffffff',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: 3
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ink-primary)' }}>{opt.title}</span>
                  <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>{opt.desc}</span>
                </button>
              );
            })}
          </div>

          {cleanupMode === 'ip' && (
            <div className="field">
              <label htmlFor={targetIpInputId}>要清理的来源 IP 地址</label>
              <input
                id={targetIpInputId}
                type="text"
                className="input mono"
                placeholder="例如：113.108.1.1"
                value={targetIp}
                onChange={(e) => setTargetIp(e.target.value)}
              />
              {distinctRecentIps.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBlockStart: 4 }}>
                  {distinctRecentIps.map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      className={`btn btn-sm mono ${targetIp.trim() === ip ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ minBlockSize: 28, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => setTargetIp(ip)}
                    >
                      {ip}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="switch-row">
            <label htmlFor={clearGeoSwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
              <span style={{ fontWeight: 500 }}>同时清空 IP 归属地缓存</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                下次相同 IP 访问时会重新解析最新省份与运营商
              </span>
            </label>
            <input
              id={clearGeoSwitchId}
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={clearGeoCache}
              onChange={(e) => setClearGeoCache(e.target.checked)}
            />
          </div>

          {dialogError && <div className="notice-banner notice-banner-danger">{dialogError}</div>}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            disabled={clearing}
            onClick={() => setClearDialogOpen(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={clearing || (cleanupMode === 'ip' && !targetIp.trim())}
            onClick={() => void handleConfirmClear()}
          >
            {clearing ? '正在清理...' : cleanupMode === 'all' ? '确认全部清空' : '确认清理'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
