import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { api, formatLocalTime, type AnalyticsOverview, type RecentVisitInfo } from '../../api/client';
import {
  EChartCanvas,
  toChinaMapShortName,
  toFullProvinceName
} from '../../components/EChartCanvas';

const EVENT_LABELS: Record<string, string> = {
  web_visit: '官网与网页访问',
  tool_use: '本地工具使用',
  transfer_enter: '进入网页互传',
  download_click: '点击下载安卓版',
  apk_download: '安装包下载',
  signal_connect: '局域网互传建连',
  relay_connect: '跨网加密转发',
  app_launch: '安卓端启动检查',
  diagnostic_upload: '诊断日志上报'
};

const CLIENT_LABELS: Record<string, string> = {
  android: '安卓客户端',
  mobile: '手机网页端',
  desktop: '电脑网页端'
};

const CHART_PALETTE = ['#0f766e', '#1e293b', '#c2410c', '#0284c7', '#4f46e5', '#64748b', '#a16207', '#71717a'];

type CleanupMode = 'all' | 'older_7' | 'older_30' | 'ip';
type PortraitTab = 'client' | 'os' | 'browser' | 'resolution';

function formatDwell(sec?: number): string {
  if (!sec || sec <= 0) return '—';
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

function escapeCsvCell(val: string | number | undefined): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function AnalyticsPanel() {
  const [days, setDays] = useState<number>(14);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [portraitTab, setPortraitTab] = useState<PortraitTab>('os');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [detailVisit, setDetailVisit] = useState<RecentVisitInfo | null>(null);

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>('all');
  const [targetIp, setTargetIp] = useState('');
  const [clearGeoCache, setClearGeoCache] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dialogError, setDialogError] = useState('');

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const detailDialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const dialogTitleId = useId();
  const detailTitleId = useId();
  const clearGeoSwitchId = useId();
  const targetIpInputId = useId();

  const load = (d = days, prov = selectedProvince) => {
    setLoading(true);
    setError('');
    api
      .adminAnalytics(d, prov)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : '加载访客与地域数据失败'))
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

  useEffect(() => {
    const el = detailDialogRef.current;
    if (!el) return;
    if (detailVisit && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!detailVisit && el.open) {
      el.close();
    }
  }, [detailVisit]);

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
    const q = searchQuery.trim().toLowerCase();
    return list.filter((v) => {
      if (selectedProvince && v.province !== selectedProvince) return false;
      if (!q) return true;
      return [
        v.ip,
        v.province,
        v.city,
        v.isp,
        v.osName,
        v.browserName,
        v.deviceModel,
        v.referrerHost,
        v.actionDetail,
        v.screenRes
      ]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q));
    });
  }, [data, selectedProvince, searchQuery]);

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
      if (detailVisit?.id === id) setDetailVisit(null);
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
      setDialogError('请先填写或选择一个要清理的来源地址');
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
      setDetailVisit(null);
      const nextProv = cleanupMode === 'all' ? '' : selectedProvince;
      if (cleanupMode === 'all') {
        setSelectedProvince('');
        setSearchQuery('');
      }
      setNotice(
        res.deleted > 0
          ? `已成功清理 ${res.deleted} 条访问与来源记录${clearGeoCache ? '（并刷新归属地缓存）' : ''}`
          : '没有符合条件的记录需要清理'
      );
      load(days, nextProv);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '清理访问记录失败');
    } finally {
      setClearing(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      '记录编号',
      '访问时间',
      '来源地址',
      '国家与地区',
      '省份',
      '城市',
      '运营商',
      '终端类型',
      '操作系统',
      '浏览器',
      '设备型号',
      '屏幕分辨率',
      '硬件概况',
      '语言',
      '时区',
      '网络环境',
      '来源渠道',
      '停留秒数',
      '行为事件',
      '页面或功能',
      '版本'
    ];
    const rows = filteredVisits.map((v) =>
      [
        v.id,
        formatLocalTime(v.createdAt),
        v.ip,
        v.country,
        v.province,
        v.city,
        v.isp,
        CLIENT_LABELS[v.clientType] || v.clientType,
        v.osName || '',
        v.browserName || '',
        v.deviceModel || '',
        v.screenRes || '',
        v.hardwareSpec || '',
        v.language || '',
        v.timezone || '',
        v.networkType || '',
        v.referrerHost || '直接访问',
        v.dwellSec ?? 0,
        EVENT_LABELS[v.eventType] || v.eventType,
        v.actionDetail || v.path,
        v.appVersion ? `v${v.appVersion}` : '网页端'
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    const bom = '\uFEFF';
    const blob = new Blob([bom + [headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `流匣访客画像明细_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const isPointerOutside = (el: HTMLDialogElement | null, e: React.PointerEvent<HTMLDialogElement>) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const maxProvUV = Math.max(1, ...(data?.provinceStats || []).map((p) => p.uniqueVisitors));

  // 1. ECharts China 34-Province Choropleth Map
  const chinaMapOption = useMemo<EChartsOption>(() => {
    const provStats = data?.provinceStats || [];
    const statByShort = new Map<string, { full: string; uv: number; events: number; share: number }>();
    for (const p of provStats) {
      const short = toChinaMapShortName(p.province);
      if (short) {
        statByShort.set(short, {
          full: p.province,
          uv: p.uniqueVisitors,
          events: p.events,
          share: p.sharePercent
        });
      }
    }
    const mapData = Array.from(statByShort.entries()).map(([short, s]) => ({
      name: short,
      value: s.uv,
      selected: selectedProvince === s.full,
      fullProvince: s.full,
      events: s.events,
      share: s.share
    }));
    const maxVal = Math.max(5, ...mapData.map((m) => m.value));

    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        borderWidth: 1,
        padding: [10, 14],
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        formatter: (params: unknown) => {
          const p = params as {
            name?: string;
            data?: { fullProvince?: string; value?: number; events?: number; share?: number };
          };
          const short = p.name || '';
          const d = p.data;
          const label = d?.fullProvince || toFullProvinceName(short);
          if (!d || !d.value) {
            return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div style="color:#a1a1aa">暂无访客记录</div>`;
          }
          return [
            `<div style="font-weight:600;margin-bottom:4px">${label}</div>`,
            `<div>独立访客：<strong>${d.value}</strong> 人（占比 ${d.share ?? 0}%）</div>`,
            `<div style="color:#d4d4d8">累计操作：${d.events ?? 0} 次 · 点击筛选明细</div>`
          ].join('');
        }
      },
      visualMap: {
        min: 0,
        max: maxVal,
        left: 14,
        bottom: 14,
        itemWidth: 10,
        itemHeight: 84,
        text: ['高活跃', '低'],
        textStyle: { color: '#52525b', fontSize: 11 },
        inRange: {
          color: ['#f1f5f4', '#b7e4dc', '#52b7a8', '#0f766e', '#0a4a45']
        }
      },
      series: [
        {
          name: '全国地域分布',
          type: 'map',
          map: 'china',
          roam: true,
          zoom: 1.18,
          center: [104.5, 35.8],
          selectedMode: 'single',
          label: {
            show: true,
            fontSize: 9.5,
            color: '#3f3f46'
          },
          itemStyle: {
            areaColor: '#f5f5f4',
            borderColor: '#d4d4d8',
            borderWidth: 0.9
          },
          emphasis: {
            label: { color: '#ffffff', fontWeight: 600 },
            itemStyle: { areaColor: '#c2410c', borderColor: '#ffffff', borderWidth: 1.2 }
          },
          select: {
            label: { color: '#ffffff', fontWeight: 600 },
            itemStyle: { areaColor: '#111215', borderColor: '#ffffff', borderWidth: 1.4 }
          },
          data: mapData
        }
      ]
    };
  }, [data, selectedProvince]);

  // 2. ECharts Multi-Day Trend Composite Chart (Bars + Smooth Gradient Area + Downloads Line)
  const trendOption = useMemo<EChartsOption>(() => {
    const trend = data?.dailyTrend || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        axisPointer: { type: 'cross', lineStyle: { color: '#a1a1aa' } }
      },
      legend: {
        top: 0,
        right: 8,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      grid: { top: 38, left: 42, right: 20, bottom: trend.length > 14 ? 48 : 28 },
      dataZoom:
        trend.length > 14
          ? [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 4, borderColor: '#e4e4e7' }]
          : undefined,
      xAxis: {
        type: 'category',
        data: trend.map((p) => p.date.slice(5)),
        axisLine: { lineStyle: { color: '#e4e4e7' } },
        axisTick: { show: false },
        axisLabel: { color: '#71717a', fontSize: 11 }
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f1f3', type: 'dashed' } },
        axisLabel: { color: '#71717a', fontSize: 11 }
      },
      series: [
        {
          name: '总访问与操作',
          type: 'bar',
          barMaxWidth: 20,
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: 'rgba(17, 18, 21, 0.14)'
          },
          emphasis: { itemStyle: { color: 'rgba(17, 18, 21, 0.34)' } },
          data: trend.map((p) => p.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: 0.35,
          symbolSize: 6,
          lineStyle: { width: 2.6, color: '#0f766e' },
          itemStyle: { color: '#0f766e', borderColor: '#ffffff', borderWidth: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(15, 118, 110, 0.24)' },
                { offset: 1, color: 'rgba(15, 118, 110, 0.01)' }
              ]
            }
          },
          data: trend.map((p) => p.uniqueVisitors)
        },
        {
          name: '安装包下载',
          type: 'line',
          smooth: 0.35,
          symbolSize: 5,
          lineStyle: { width: 2, color: '#c2410c', type: 'dashed' },
          itemStyle: { color: '#c2410c' },
          data: trend.map((p) => p.downloads)
        }
      ]
    };
  }, [data]);

  // 3. ECharts 24-Hour Peak Distribution Chart
  const hourlyOption = useMemo<EChartsOption>(() => {
    const hours = data?.hourlyTrend || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12 }
      },
      grid: { top: 18, left: 34, right: 14, bottom: 26 },
      xAxis: {
        type: 'category',
        data: hours.map((h) => h.hour.slice(0, 2)),
        axisLine: { lineStyle: { color: '#e4e4e7' } },
        axisTick: { show: false },
        axisLabel: { color: '#71717a', fontSize: 10.5, interval: 2 }
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f1f3', type: 'dashed' } },
        axisLabel: { color: '#71717a', fontSize: 10.5 }
      },
      series: [
        {
          name: '活跃事件',
          type: 'bar',
          barMaxWidth: 12,
          itemStyle: {
            borderRadius: [4, 4, 0, 0],
            color: (params) => {
              const v = Number(params.value || 0);
              return v > 0 ? '#0f766e' : '#e4e4e7';
            }
          },
          data: hours.map((h) => h.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: 0.4,
          symbol: 'none',
          lineStyle: { width: 2, color: '#111215' },
          data: hours.map((h) => h.uniqueVisitors)
        }
      ]
    };
  }, [data]);

  // 4. ECharts Visitor Conversion Funnel
  const funnelOption = useMemo<EChartsOption>(() => {
    const items = data?.funnelStats || [];
    const maxVal = Math.max(1, ...items.map((i) => i.count));
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        formatter: (params: unknown) => {
          const p = params as { name?: string; value?: number };
          const pct = Math.round(((p.value || 0) / maxVal) * 1000) / 10;
          return `${p.name}：<strong>${p.value || 0}</strong> 人（转化率 ${pct}%）`;
        }
      },
      color: ['#111215', '#334155', '#0f766e', '#c2410c'],
      series: [
        {
          name: '访客转化漏斗',
          type: 'funnel',
          left: '8%',
          right: '8%',
          top: 10,
          bottom: 10,
          minSize: '26%',
          maxSize: '100%',
          sort: 'none',
          gap: 4,
          label: {
            show: true,
            position: 'inside',
            color: '#ffffff',
            fontSize: 12,
            formatter: '{b} · {c}人'
          },
          itemStyle: { borderColor: '#ffffff', borderWidth: 1.5, borderRadius: 4 },
          data: items.map((i) => ({ name: i.label, value: i.count }))
        }
      ]
    };
  }, [data]);

  // 5. ECharts Device/OS/Browser/Resolution Portrait Donut
  const activePortraitList = useMemo(() => {
    if (!data) return [];
    switch (portraitTab) {
      case 'client':
        return data.clientStats || [];
      case 'os':
        return data.osStats || [];
      case 'browser':
        return data.browserStats || [];
      case 'resolution':
        return data.resolutionStats || [];
    }
  }, [data, portraitTab]);

  const portraitOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        formatter: '{b}：<strong>{c}</strong>（{d}%）'
      },
      legend: {
        orient: 'vertical',
        right: 6,
        top: 'middle',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: '#3f3f46', fontSize: 12 }
      },
      color: CHART_PALETTE,
      series: [
        {
          name: '访客设备画像',
          type: 'pie',
          radius: ['48%', '76%'],
          center: ['33%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: { borderRadius: 6, borderColor: '#ffffff', borderWidth: 2 },
          label: { show: false },
          emphasis: {
            label: { show: true, fontSize: 13, fontWeight: 600, color: '#111215' }
          },
          data: activePortraitList.map((item) => ({ name: item.label, value: item.count }))
        }
      ]
    };
  }, [activePortraitList]);

  // 6. ECharts Referrer Sources Horizontal Bar
  const referrerOption = useMemo<EChartsOption>(() => {
    const items = [...(data?.referrerStats || [])].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12 }
      },
      grid: { top: 8, left: 104, right: 28, bottom: 16 },
      xAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f1f3', type: 'dashed' } },
        axisLabel: { color: '#71717a', fontSize: 11 }
      },
      yAxis: {
        type: 'category',
        data: items.map((i) => i.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: '#27272a', fontSize: 12, width: 92, overflow: 'truncate' }
      },
      series: [
        {
          name: '来源次数',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { borderRadius: [0, 6, 6, 0], color: '#0f766e' },
          label: { show: true, position: 'right', color: '#52525b', fontSize: 11 },
          data: items.map((i) => i.count)
        }
      ]
    };
  }, [data]);

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      {/* Header & Controls */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22 }}>访客洞察与全国地域可视化大屏</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            实时汇总访客地理热力、终端系统、来源渠道、停留时长与功能转化漏斗，全部基于真实访问数据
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
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={filteredVisits.length === 0}
            onClick={handleExportCsv}
          >
            导出表格
          </button>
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

      {/* 6-Cell KPI Strip (Pure Chinese) */}
      <div className="metric-strip metric-strip-3" role="region" aria-label="访客规模核心指标">
        <div className="metric-cell">
          <div className="metric-cell-head"><span>累计独立访客</span></div>
          <div className="metric-cell-value">{data?.summary.totalUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">累计产生 {data?.summary.totalEvents ?? 0} 次访问与互动</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>今日活跃访客</span>
            <span className="status-dot status-dot-live status-dot-pulse" />
          </div>
          <div className="metric-cell-value">{data?.summary.todayUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">今日共 {data?.summary.todayEvents ?? 0} 次操作事件</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>近七日活跃与回访</span></div>
          <div className="metric-cell-value">{data?.summary.weekUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">
            多次回访占比 {data?.summary.returnVisitorRate ?? 0}%
          </div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>平均页面停留</span></div>
          <div className="metric-cell-value">{formatDwell(data?.summary.avgDwellSec)}</div>
          <div className="metric-cell-sub">按真实离页心跳统计</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>工具体验与下载</span></div>
          <div className="metric-cell-value">{(data?.summary.toolUses ?? 0) + (data?.summary.totalDownloads ?? 0)}</div>
          <div className="metric-cell-sub">
            工具与互传 {data?.summary.toolUses ?? 0} · 下载 {data?.summary.totalDownloads ?? 0}
          </div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>覆盖全国省份与地区</span></div>
          <div className="metric-cell-value">{data?.summary.provinceCount ?? 0}</div>
          <div className="metric-cell-sub">自动归并省市与运营商</div>
        </div>
      </div>

      {/* Visual Row 1: Interactive China Choropleth Map + Province Leaderboard */}
      <div className="viz-grid-map">
        <section className="panel" style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <h2 style={{ fontSize: 15.5 }}>全国访客地理热力地图</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                支持滚轮缩放与拖拽，点击地图任意省份即可联动筛选下方访客明细
              </p>
            </div>
            {selectedProvince && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedProvince('')}>
                已选：{selectedProvince} · 清除
              </button>
            )}
          </div>

          <EChartCanvas
            option={chinaMapOption}
            height={380}
            needChinaMap={true}
            ariaLabel="全国各省份访客分布交互地图"
            onChartClick={(params) => {
              if (!params.name) return;
              const full = toFullProvinceName(params.name);
              setSelectedProvince((prev) => (prev === full ? '' : full));
            }}
          />
        </section>

        <section className="panel" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15.5 }}>省级活跃排行</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                与左侧地图实时双向联动
              </p>
            </div>
            {selectedProvince && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedProvince('')}>
                查看全国
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gap: 8, maxBlockSize: 360, overflowY: 'auto', paddingInlineEnd: 4 }}>
            {(data?.provinceStats || []).map((p, idx) => {
              const pct = Math.max(5, Math.round((p.uniqueVisitors / maxProvUV) * 100));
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
                    border: `1px solid ${active ? 'var(--brand-celadon)' : 'var(--border-hairline)'}`,
                    background: active ? 'var(--brand-celadon-tint)' : '#ffffff',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: 7,
                    transition: 'border-color 160ms ease, background-color 160ms ease'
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
                        background: idx === 0 ? 'var(--brand-celadon)' : idx === 1 ? '#1e293b' : '#64748b'
                      }}
                    />
                  </div>
                </button>
              );
            })}
            {!loading && (data?.provinceStats || []).length === 0 && (
              <p style={{ color: 'var(--ink-tertiary)', fontSize: 13, textAlign: 'center', padding: 28 }}>
                暂无地域统计数据，访客打开官网或客户端后将实时解析归属省份
              </p>
            )}
          </div>
        </section>
      </div>

      {/* Visual Row 2: Multi-Day Composite Trend + 24-Hour Peak Distribution */}
      <div className="viz-grid-map">
        <section className="panel" style={{ display: 'grid', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>近 {days} 日访客、操作与下载趋势</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              按北京时间自然日聚合，悬停十字准星查看每日独立访客与下载转化
            </p>
          </div>
          <EChartCanvas option={trendOption} height={272} ariaLabel="近多日独立访客与操作趋势图" />
        </section>

        <section className="panel" style={{ display: 'grid', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>全天 24 小时访问高峰分布</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              识别访客集中活跃时段，便于选择最佳发版与公告推送窗口
            </p>
          </div>
          <EChartCanvas option={hourlyOption} height={272} ariaLabel="全天24小时访问高峰分布图" />
        </section>
      </div>

      {/* Visual Row 3: Visitor Portrait + Referrer Sources + Conversion Funnel */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 18 }}>
        <section className="panel" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <h2 style={{ fontSize: 15.5 }}>访客设备与环境画像</h2>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {(
                [
                  ['os', '系统'],
                  ['browser', '浏览器'],
                  ['client', '终端'],
                  ['resolution', '分辨率']
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`btn btn-sm ${portraitTab === key ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => setPortraitTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {activePortraitList.length > 0 ? (
            <EChartCanvas option={portraitOption} height={236} ariaLabel="访客设备与系统分布图" />
          ) : (
            <div style={{ blockSize: 236, display: 'grid', placeItems: 'center', color: 'var(--ink-tertiary)', fontSize: 13 }}>
              等待访客接入后自动生成画像
            </div>
          )}
        </section>

        <section className="panel" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>访问来源渠道分析</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              自动归类直接访问、代码仓库、搜索引擎与社媒分享
            </p>
          </div>
          {(data?.referrerStats || []).length > 0 ? (
            <EChartCanvas option={referrerOption} height={236} ariaLabel="访问来源渠道分布图" />
          ) : (
            <div style={{ blockSize: 236, display: 'grid', placeItems: 'center', color: 'var(--ink-tertiary)', fontSize: 13 }}>
              暂无来源记录
            </div>
          )}
        </section>

        <section className="panel" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>访客使用转化漏斗</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              从打开官网到深度停留、使用工具或下载安装包的完整路径
            </p>
          </div>
          <EChartCanvas option={funnelOption} height={236} ariaLabel="访客使用转化漏斗图" />
        </section>
      </div>

      {/* Hot Pages / Feature Usage Strip */}
      {(data?.actionStats || []).length > 0 && (
        <section className="panel" style={{ display: 'grid', gap: 12 }}>
          <h2 style={{ fontSize: 15.5 }}>热门页面与在线功能使用排行</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
            {(data?.actionStats || []).slice(0, 8).map((act, idx) => {
              const top = Math.max(1, data?.actionStats?.[0]?.count || 1);
              const pct = Math.max(6, Math.round((act.count / top) * 100));
              return (
                <div
                  key={act.key}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-hairline)',
                    background: 'var(--surface-console)',
                    display: 'grid',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, gap: 8 }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {idx + 1}. {act.label}
                    </span>
                    <span className="tabular" style={{ color: 'var(--ink-secondary)', flexShrink: 0 }}>
                      {act.count} 次
                    </span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 4 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${pct}%`, background: idx === 0 ? 'var(--brand-celadon)' : '#1e293b' }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Rich Real-Time Visitor Details Table */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>
              实时访客明细与设备画像（{filteredVisits.length}）
              {selectedProvince ? ` · ${selectedProvince}` : ''}
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              点击任意访客行可查看完整硬件、分辨率、时区、网络与来访频次画像
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="input"
              style={{ inlineSize: 260, maxInlineSize: '100%' }}
              placeholder="搜索地址、省市、系统、浏览器或来源..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={(data?.summary.totalEvents ?? 0) === 0}
              onClick={() => openClearDialog('ip', searchQuery.trim())}
            >
              按地址清理
            </button>
          </div>
        </div>

        <div tabIndex={0} role="region" aria-label="实时访客明细表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>访问时间</th>
                <th>来源地址与归属地</th>
                <th>系统与浏览器</th>
                <th>分辨率与网络</th>
                <th>来源渠道</th>
                <th>停留时长</th>
                <th>触发行为</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredVisits.map((v) => (
                <tr
                  key={v.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setDetailVisit(v)}
                >
                  <th className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                    {formatLocalTime(v.createdAt).slice(5)}
                  </th>
                  <td data-label="来源地址与归属地">
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{v.ip}</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      {v.province || '解析中'}
                      {v.city ? ` · ${v.city}` : ''}
                      {v.isp ? ` · ${v.isp}` : ''}
                    </div>
                  </td>
                  <td data-label="系统与浏览器">
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                      {v.osName || CLIENT_LABELS[v.clientType] || v.clientType}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      {v.browserName || '—'}
                      {v.deviceModel ? ` · ${v.deviceModel}` : ''}
                    </div>
                  </td>
                  <td data-label="分辨率与网络">
                    <div className="tabular" style={{ fontSize: 12.5 }}>{v.screenRes || '—'}</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      {[v.networkType, v.hardwareSpec].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </td>
                  <td data-label="来源渠道">
                    <span className="badge">{v.referrerHost || '直接访问'}</span>
                  </td>
                  <td data-label="停留时长" className="tabular" style={{ whiteSpace: 'nowrap' }}>
                    {formatDwell(v.dwellSec)}
                  </td>
                  <td data-label="触发行为">
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                      {v.actionDetail || EVENT_LABELS[v.eventType] || v.eventType}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>
                      {v.appVersion ? `版本 ${v.appVersion}` : CLIENT_LABELS[v.clientType] || '网页端'}
                      {v.visitCount && v.visitCount > 1 ? ` · 累计来访 ${v.visitCount} 次` : ''}
                    </div>
                  </td>
                  <td data-label="操作" onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ minBlockSize: 28, padding: '0 9px', fontSize: 12 }}
                        onClick={() => setDetailVisit(v)}
                      >
                        画像
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        style={{ minBlockSize: 28, padding: '0 9px', fontSize: 12 }}
                        disabled={deletingId === v.id}
                        onClick={() => void handleDeleteSingle(v.id)}
                      >
                        {deletingId === v.id ? '删中' : '删除'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredVisits.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 28 }}>
                    暂无匹配的访客记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Visitor Portrait Detail Dialog */}
      <dialog
        ref={detailDialogRef}
        aria-labelledby={detailTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (detailDialogRef.current) detailDialogRef.current.returnValue = '';
          setDetailVisit(null);
        }}
        onPointerDown={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype)) {
            pressedOutsideRef.current = isPointerOutside(detailDialogRef.current, e);
          }
        }}
        onPointerUp={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutsideRef.current && isPointerOutside(detailDialogRef.current, e)) {
            setDetailVisit(null);
          }
          pressedOutsideRef.current = false;
        }}
      >
        {detailVisit && (
          <>
            <div className="modal-header">
              <h2 id={detailTitleId} style={{ fontSize: 18 }}>
                访客完整画像 · 记录 #{detailVisit.id}
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
                {formatLocalTime(detailVisit.createdAt)} · {detailVisit.province || '未知地区'}
                {detailVisit.city ? ` ${detailVisit.city}` : ''}
                {detailVisit.isp ? `（${detailVisit.isp}）` : ''}
              </p>
            </div>
            <div className="modal-body">
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 10
                }}
              >
                {[
                  ['来源网络地址', detailVisit.ip],
                  ['归属地与运营商', [detailVisit.country, detailVisit.province, detailVisit.city, detailVisit.isp].filter(Boolean).join(' · ') || '解析中'],
                  ['终端与设备型号', [CLIENT_LABELS[detailVisit.clientType] || detailVisit.clientType, detailVisit.deviceModel].filter(Boolean).join(' · ')],
                  ['操作系统', detailVisit.osName || '未上报'],
                  ['浏览器或客户端', detailVisit.browserName || '未上报'],
                  ['屏幕分辨率', detailVisit.screenRes || '未上报'],
                  ['硬件规格概况', detailVisit.hardwareSpec || '未上报'],
                  ['网络环境', detailVisit.networkType || '未上报'],
                  ['语言与时区', [detailVisit.language, detailVisit.timezone].filter(Boolean).join(' · ') || '未上报'],
                  ['访问来源渠道', detailVisit.referrerHost || '直接访问'],
                  ['页面停留时长', formatDwell(detailVisit.dwellSec)],
                  ['同访客累计互动', `${detailVisit.visitCount || 1} 次`],
                  ['触发事件', EVENT_LABELS[detailVisit.eventType] || detailVisit.eventType],
                  ['页面与功能详情', detailVisit.actionDetail || detailVisit.path || '/']
                ].map(([label, val]) => (
                  <div
                    key={label}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-console)',
                      border: '1px solid var(--border-hairline)',
                      display: 'grid',
                      gap: 3
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>{label}</span>
                    <strong style={{ fontSize: 13, color: 'var(--ink-primary)', overflowWrap: 'anywhere' }}>{val}</strong>
                  </div>
                ))}
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  const ipToClear = detailVisit.ip;
                  setDetailVisit(null);
                  openClearDialog('ip', ipToClear);
                }}
              >
                清理该地址全部记录
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setDetailVisit(null)}>
                关闭
              </button>
            </div>
          </>
        )}
      </dialog>

      {/* Cleanup Confirmation Dialog */}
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
            pressedOutsideRef.current = isPointerOutside(dialogRef.current, e);
          }
        }}
        onPointerUp={(e) => {
          if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutsideRef.current && isPointerOutside(dialogRef.current, e)) {
            setClearDialogOpen(false);
          }
          pressedOutsideRef.current = false;
        }}
      >
        <div className="modal-header">
          <h2 id={dialogTitleId} style={{ fontSize: 18 }}>
            清理访客与归属地统计记录
          </h2>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
            当前共存储 {data?.summary.totalEvents ?? 0} 条访问事件，清理后不可恢复并会写入操作审计。
          </p>
        </div>

        <div className="modal-body">
          <div style={{ display: 'grid', gap: 8 }}>
            {[
              { id: 'all' as CleanupMode, title: '清空全部访问与地址记录', desc: '将累计访客、全国地图分布与明细表全部重置归零' },
              { id: 'ip' as CleanupMode, title: '按指定来源地址清理全部记录', desc: '适合清除本机或测试环境产生的访问数据' },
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
              <label htmlFor={targetIpInputId}>要清理的来源网络地址</label>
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
              <span style={{ fontWeight: 500 }}>同时清空归属地解析缓存</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                下次相同地址访问时会重新解析最新省份与运营商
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
