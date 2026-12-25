import { useEffect, useMemo, useState } from 'react';
import { api, type AnalyticsOverview } from '../../api/client';

const DONUT_COLORS = ['#007aff', '#10b981', '#7b61ff', '#f59e0b', '#ef4444'];

const EVENT_LABELS: Record<string, string> = {
  web_visit: '官网/网页访问',
  apk_download: '安装包下载',
  signal_connect: '局域网互传建连',
  app_launch: '安卓启动检查',
  diagnostic_upload: '诊断日志上传'
};

const CLIENT_LABELS: Record<string, string> = {
  android: '安卓客户端',
  mobile: '手机网页端',
  desktop: '电脑网页端'
};

export function AnalyticsPanel() {
  const [days, setDays] = useState<number>(14);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<string>('');
  const [searchIp, setSearchIp] = useState('');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const load = (d = days) => {
    setLoading(true);
    setError('');
    api
      .adminAnalytics(d)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : '加载用户与地域数据失败'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(days);
  }, [days]);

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

  const trend = data?.dailyTrend || [];
  const maxTrendVal = Math.max(1, ...trend.map((p) => Math.max(p.uniqueVisitors, p.totalEvents)));
  const maxProvUV = Math.max(1, ...(data?.provinceStats || []).map((p) => p.uniqueVisitors));

  const clientTotal = Math.max(
    1,
    (data?.clientStats || []).reduce((acc, item) => acc + item.count, 0)
  );

  // Build SVG Donut arcs
  const donutSegments = useMemo(() => {
    const stats = data?.clientStats || [];
    const radius = 52;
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 24 }}>用户统计、活跃趋势与地域分布</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            实时统计累计使用人数、终端构成、IP 归属省份/城市分布与每日访问下载趋势
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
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
          <button type="button" className="btn btn-outline btn-sm" onClick={() => load(days)}>
            刷新统计
          </button>
        </div>
      </div>

      {error && <div className="badge badge-danger" style={{ padding: '8px 14px' }}>{error}</div>}

      {/* Top KPI Strip */}
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">累计使用用户（独立 UV）</div>
          <div className="metric-value" style={{ color: 'var(--accent)' }}>
            {data?.summary.totalUniqueUsers ?? 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">今日活跃用户（DAU）</div>
          <div className="metric-value" style={{ color: 'var(--success)' }}>
            {data?.summary.todayUniqueUsers ?? 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">近 7 日活跃用户（WAU）</div>
          <div className="metric-value">{data?.summary.weekUniqueUsers ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">累计使用与访问次数</div>
          <div className="metric-value">{data?.summary.totalEvents ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">今日访问与操作</div>
          <div className="metric-value">{data?.summary.todayEvents ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">已覆盖国内省份/地区</div>
          <div className="metric-value">{data?.summary.provinceCount ?? 0}</div>
        </div>
      </div>

      {/* Visual Chart 1: Interactive Multi-Day Usage & UV Trend Chart (Pure SVG) */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 17 }}>近 {days} 日用户活跃与使用趋势</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
              蓝色柱体为总使用/访问次数，绿色折线为当日独立用户数（UV），悬停查看单日明细
            </p>
          </div>
          {activeHoverPoint && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="badge">{activeHoverPoint.date}</span>
              <span className="badge badge-success">独立用户 {activeHoverPoint.uniqueVisitors}</span>
              <span className="badge badge-accent">总操作 {activeHoverPoint.totalEvents}</span>
              <span className="badge badge-ember">APK 下载 {activeHoverPoint.downloads}</span>
            </div>
          )}
        </div>

        <div style={{ inlineSize: '100%', overflowX: 'auto' }}>
          <svg
            viewBox={`0 0 ${Math.max(560, trend.length * 42)} 210`}
            style={{ width: '100%', minWidth: 520, height: 210, display: 'block' }}
            role="img"
            aria-label="近多日用户活跃趋势图"
          >
            {/* Horizontal gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((r) => {
              const y = 172 - r * 144;
              return (
                <g key={r}>
                  <line x1={32} y1={y} x2={Math.max(548, trend.length * 42 - 12)} y2={y} stroke="#e2eaf3" strokeDasharray="3 4" />
                  <text x={26} y={y + 4} textAnchor="end" fontSize="10" fill="#7f90a8">
                    {Math.round(maxTrendVal * r)}
                  </text>
                </g>
              );
            })}

            {/* Bars for totalEvents */}
            {trend.map((pt, idx) => {
              const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
              const cx = 44 + idx * step + step * 0.5;
              const barW = Math.min(22, step * 0.48);
              const barH = Math.max(pt.totalEvents > 0 ? 4 : 0, (pt.totalEvents / maxTrendVal) * 144);
              const y = 172 - barH;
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
                    rx={6}
                    fill={isHovered ? '#007aff' : 'rgba(0, 122, 255, 0.28)'}
                  />
                  {(trend.length <= 14 || idx % 2 === 0 || idx === trend.length - 1) && (
                    <text x={cx} y={194} textAnchor="middle" fontSize="10" fill="#7f90a8">
                      {pt.date.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Smooth polyline for uniqueVisitors */}
            {trend.length > 1 && (
              <polyline
                fill="none"
                stroke="#10b981"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={trend
                  .map((pt, idx) => {
                    const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
                    const cx = 44 + idx * step + step * 0.5;
                    const cy = 172 - (pt.uniqueVisitors / maxTrendVal) * 144;
                    return `${cx},${cy}`;
                  })
                  .join(' ')}
              />
            )}

            {/* UV dots */}
            {trend.map((pt, idx) => {
              const step = (Math.max(548, trend.length * 42 - 12) - 44) / Math.max(1, trend.length);
              const cx = 44 + idx * step + step * 0.5;
              const cy = 172 - (pt.uniqueVisitors / maxTrendVal) * 144;
              return (
                <circle
                  key={`dot-${pt.date}`}
                  cx={cx}
                  cy={cy}
                  r={hoverIdx === idx ? 5.5 : 3.5}
                  fill="#10b981"
                  stroke="#ffffff"
                  strokeWidth="2"
                  style={{ pointerEvents: 'none' }}
                />
              );
            })}
          </svg>
        </div>
      </section>

      {/* Visual Chart 2: Province Distribution Ranking + Client Donut & Event Breakdown */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: 18 }}>
        <section className="panel" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 17 }}>全国各省份用户分布排行</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
                点击任意省份可筛选下方 IP 访问明细
              </p>
            </div>
            {selectedProvince && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedProvince('')}>
                清除省份筛选
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gap: 10, maxBlockSize: 330, overflowY: 'auto', paddingInlineEnd: 4 }}>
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
                    borderRadius: 14,
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--border-hairline)'}`,
                    background: active ? 'var(--accent-tint)' : 'var(--surface-tile)',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13.5 }}>
                    <span style={{ fontWeight: 600 }}>
                      <span className="mono" style={{ color: 'var(--ink-tertiary)', marginInlineEnd: 8 }}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {p.province}
                    </span>
                    <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                      <strong style={{ color: 'var(--accent)' }}>{p.uniqueVisitors}</strong> 人 · {p.events} 次（{p.sharePercent}%）
                    </span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 6 }}>
                    <div
                      className="progress-fill"
                      style={{
                        width: `${pct}%`,
                        background: idx === 0 ? 'linear-gradient(90deg,#007aff,#39aeff)' : 'linear-gradient(90deg,#007aff,#10b981)'
                      }}
                    />
                  </div>
                </button>
              );
            })}
            {!loading && (data?.provinceStats || []).length === 0 && (
              <p style={{ color: 'var(--ink-tertiary)', fontSize: 13, textAlign: 'center', padding: 20 }}>
                暂无地域统计数据，用户访问官网或使用软件后自动实时归属解析
              </p>
            )}
          </div>
        </section>

        <section className="panel" style={{ display: 'grid', gap: 18, alignContent: 'start' }}>
          <h2 style={{ fontSize: 17 }}>终端构成与功能行为占比</h2>

          <div style={{ display: 'flex', alignItems: 'center', gap: 22, flexWrap: 'wrap' }}>
            <svg width="136" height="136" viewBox="0 0 136 136" role="img" aria-label="终端分布环形图">
              <circle cx="68" cy="68" r="52" fill="none" stroke="#e2eaf3" strokeWidth="16" />
              <g transform="rotate(-90 68 68)">
                {donutSegments.map((seg) => (
                  <circle
                    key={seg.key}
                    cx="68"
                    cy="68"
                    r="52"
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="16"
                    strokeDasharray={`${seg.dash} ${seg.gap}`}
                    strokeDashoffset={seg.offset}
                  />
                ))}
              </g>
              <text x="68" y="65" textAnchor="middle" fontSize="18" fontWeight="700" fill="#0f172a">
                {data?.summary.totalUniqueUsers ?? 0}
              </text>
              <text x="68" y="83" textAnchor="middle" fontSize="11" fill="#7f90a8">
                独立用户
              </text>
            </svg>

            <div style={{ display: 'grid', gap: 8, flex: 1, minInlineSize: 140 }}>
              {donutSegments.map((seg) => (
                <div key={seg.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ inlineSize: 10, blockSize: 10, borderRadius: 3, background: seg.color }} />
                    <span>{seg.label}</span>
                  </span>
                  <strong>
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
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>核心行为分布</div>
            {(data?.eventStats || []).map((ev) => {
              const totalEv = Math.max(1, data?.summary.totalEvents ?? 1);
              const pct = Math.max(3, Math.round((ev.count / totalEv) * 100));
              return (
                <div key={ev.key} style={{ display: 'grid', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                    <span>{ev.label}</span>
                    <span className="mono" style={{ color: 'var(--ink-secondary)' }}>
                      {ev.count} 次（{pct}%）
                    </span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 6 }}>
                    <div className="progress-fill" style={{ width: `${pct}%` }} />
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
          <div>
            <h2 style={{ fontSize: 17 }}>
              实时访问 IP 与归属地明细（{filteredVisits.length}）
              {selectedProvince ? ` · 已筛选：${selectedProvince}` : ''}
            </h2>
          </div>
          <input
            type="search"
            className="input"
            style={{ maxInlineSize: 280 }}
            placeholder="搜索 IP、省份、城市或运营商..."
            value={searchIp}
            onChange={(e) => setSearchIp(e.target.value)}
          />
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
              </tr>
            </thead>
            <tbody>
              {filteredVisits.map((v) => (
                <tr key={v.id}>
                  <th className="mono" style={{ fontSize: 12 }}>
                    {v.createdAt.replace('T', ' ').slice(0, 19)}
                  </th>
                  <td data-label="来源 IP" className="mono">
                    {v.ip}
                  </td>
                  <td data-label="归属省份 / 城市">
                    <span className="badge badge-accent" style={{ marginInlineEnd: 6 }}>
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
                </tr>
              ))}
              {filteredVisits.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 26 }}>
                    暂无匹配的访问记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
