import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { api, formatLocalTime, type AnalyticsOverview, type RecentVisitInfo } from '../../api/client';
import {
  EChartCanvas,
  toChinaMapShortName,
  toFullProvinceName
} from '../../components/EChartCanvas';
import { IconGlobe, IconSheet } from '../../components/Icons';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { AnimatedNumber, DeltaTag } from './AdminWidgets';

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

const CHART_PALETTE = ['#2563eb', '#059669', '#4f46e5', '#d97706', '#0d9488', '#475569', '#db2777', '#64748b'];
const FUNNEL_COLORS = ['#1e3a5f', '#2563eb', '#059669', '#d97706'];

type CleanupMode = 'all' | 'older_7' | 'older_30' | 'ip';
type PortraitTab = 'client' | 'os' | 'browser' | 'resolution';

function formatDwell(sec?: number): string {
  if (!sec || sec <= 0) return '暂无';
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

function humanizeActionLabel(raw?: string, eventType?: string): string {
  const s = (raw || '').trim();
  if (s && !s.startsWith('/')) return s;
  if (s.startsWith('/dl/') || (s.includes('/releases/') && s.includes('/download'))) {
    return '下载安卓安装包';
  }
  if (s.startsWith('/api/v1/ws/signal')) return '局域网设备互传配对';
  if (s.startsWith('/api/v1/ws/relay')) return '跨网加密转发通道';
  if (s.startsWith('/api/v1/client/check-update')) return '安卓端启动检查更新';
  if (s.startsWith('/api/v1/client/telemetry') || s.startsWith('/api/v1/client/crash')) return '客户端诊断日志上报';
  if (s.startsWith('/api/v1/client/resources')) return '按需下载离线资源包';
  if (s.startsWith('/transfer')) return '打开网页互传工作台';
  if (s === '/' || s === '') return EVENT_LABELS[eventType || ''] || '访问流匣官网首页';
  if (s.startsWith('/api/')) return '系统服务接口访问';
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
        humanizeActionLabel(v.actionDetail || v.path, v.eventType),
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

  const handleExportExcel = () => {
    const today = new Date().toISOString().slice(0, 10);
    const sum = data?.summary;
    downloadXlsxWorkbook(`流匣访客画像与地域报表_${today}.xlsx`, [
      {
        name: '实时访客画像明细',
        title: `流匣后台 · 实时访客画像明细（${today}${selectedProvince ? ` · 筛选：${selectedProvince}` : ''} · 纯本地浏览器生成，不存服务器）`,
        columns: [
          { header: '记录编号', width: 11 },
          { header: '访问时间', width: 21 },
          { header: '来源地址', width: 17 },
          { header: '省份', width: 14 },
          { header: '城市', width: 12 },
          { header: '运营商', width: 14 },
          { header: '终端类型', width: 13 },
          { header: '操作系统', width: 16 },
          { header: '浏览器或客户端', width: 16 },
          { header: '设备型号', width: 15 },
          { header: '屏幕分辨率', width: 18 },
          { header: '硬件概况', width: 18 },
          { header: '网络环境', width: 16 },
          { header: '来源渠道', width: 15 },
          { header: '停留秒数', width: 11 },
          { header: '行为事件', width: 16 },
          { header: '页面与功能详情', width: 22 }
        ],
        rows: filteredVisits.map((v) => [
          v.id,
          formatLocalTime(v.createdAt),
          v.ip,
          v.province || '未知地区',
          v.city || '—',
          v.isp || '—',
          CLIENT_LABELS[v.clientType] || v.clientType,
          v.osName || '未上报',
          v.browserName || '未上报',
          v.deviceModel || '未上报',
          v.screenRes || '未上报',
          v.hardwareSpec || '—',
          v.networkType || '—',
          v.referrerHost || '直接访问',
          v.dwellSec ?? 0,
          EVENT_LABELS[v.eventType] || v.eventType,
          humanizeActionLabel(v.actionDetail || v.path, v.eventType)
        ])
      },
      {
        name: '各省地域分布',
        title: `流匣全国各省份访客活跃排行（${today}）`,
        columns: [
          { header: '排名', width: 10 },
          { header: '省份 / 地区', width: 20 },
          { header: '独立访客数', width: 15 },
          { header: '累计互动次数', width: 15 },
          { header: '占比（%）', width: 14 }
        ],
        rows: (data?.provinceStats || []).map((p, i) => [
          i + 1,
          p.province,
          p.uniqueVisitors,
          p.events,
          p.sharePercent
        ])
      },
      {
        name: '近多日访问趋势',
        title: `流匣近 ${days} 日访客、互动与下载趋势（${today}）`,
        columns: [
          { header: '日期（北京时间）', width: 18 },
          { header: '独立访客数', width: 15 },
          { header: '总访问与互动', width: 15 },
          { header: '安装包下载量', width: 15 }
        ],
        rows: (data?.dailyTrend || []).map((p) => [p.date, p.uniqueVisitors, p.totalEvents, p.downloads])
      },
      {
        name: '运营指标汇总',
        title: `流匣访客规模与转化核心摘要（${today}）`,
        columns: [
          { header: '核心指标', width: 24 },
          { header: '统计结果', width: 18 },
          { header: '说明', width: 42 }
        ],
        rows: [
          ['累计独立访客', sum?.totalUniqueUsers ?? 0, `累计产生 ${sum?.totalEvents ?? 0} 次访问与功能互动`],
          ['今日活跃访客', sum?.todayUniqueUsers ?? 0, `昨日 ${sum?.yesterdayUniqueUsers ?? 0} 人 · 今日互动 ${sum?.todayEvents ?? 0} 次`],
          ['近七日活跃访客', sum?.weekUniqueUsers ?? 0, `老访客回访占比 ${sum?.returnVisitorRate ?? 0}%`],
          ['平均页面停留（秒）', sum?.avgDwellSec ?? 0, '按真实离页心跳计算'],
          ['工具与互传体验', sum?.toolUses ?? 0, `安装包下载 ${sum?.totalDownloads ?? 0} 次`],
          ['覆盖省份与地区', sum?.provinceCount ?? 0, '已自动归并省市行政区与运营商']
        ]
      }
    ]);
    setNotice('已于本地浏览器导出 4 工作表标准 Excel 文件（.xlsx），服务器不保存任何导出数据');
  };

  const isPointerOutside = (el: HTMLDialogElement | null, e: React.PointerEvent<HTMLDialogElement>) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const maxProvUV = Math.max(1, ...(data?.provinceStats || []).map((p) => p.uniqueVisitors));

  // Window summaries for card header callouts
  const trendWindowSummary = useMemo(() => {
    const list = data?.dailyTrend || [];
    const totalEvents = list.reduce((s, p) => s + p.totalEvents, 0);
    const totalDownloads = list.reduce((s, p) => s + p.downloads, 0);
    return { totalEvents, totalDownloads };
  }, [data]);

  const peakHourSummary = useMemo(() => {
    const hours = data?.hourlyTrend || [];
    let best = { hour: '—', totalEvents: 0 };
    for (const h of hours) {
      if (h.totalEvents > best.totalEvents) {
        best = { hour: h.hour, totalEvents: h.totalEvents };
      }
    }
    return best;
  }, [data]);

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
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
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
            `<div style="color:#d4d4d8">累计操作：${d.events ?? 0} 次 · 点击联动筛选</div>`
          ].join('');
        }
      },
      visualMap: {
        min: 0,
        max: maxVal,
        left: 14,
        bottom: 14,
        itemWidth: 10,
        itemHeight: 82,
        text: ['高活跃', '低'],
        textStyle: { color: '#52525b', fontSize: 11 },
        inRange: {
          color: ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a']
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
            areaColor: '#f6f5f2',
            borderColor: '#d4d4d8',
            borderWidth: 0.9
          },
          emphasis: {
            label: { color: '#ffffff', fontWeight: 600 },
            itemStyle: { areaColor: '#d97706', borderColor: '#ffffff', borderWidth: 1.2 }
          },
          select: {
            label: { color: '#ffffff', fontWeight: 600 },
            itemStyle: { areaColor: '#1e3a5f', borderColor: '#ffffff', borderWidth: 1.4 }
          },
          data: mapData
        }
      ]
    };
  }, [data, selectedProvince]);

  // 2. ECharts Multi-Day Trend Composite Chart
  const trendOption = useMemo<EChartsOption>(() => {
    const trend = data?.dailyTrend || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        padding: [10, 14],
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15, 118, 110, 0.06)' } }
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 16,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      grid: { top: 38, left: 40, right: 16, bottom: trend.length > 14 ? 46 : 26 },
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
        min: 0,
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f0ec', type: 'dashed' } },
        axisLabel: { color: '#71717a', fontSize: 11 }
      },
      series: [
        {
          name: '总访问与操作',
          type: 'bar',
          barMaxWidth: 22,
          itemStyle: {
            borderRadius: [6, 6, 0, 0],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(30, 41, 59, 0.28)' },
                { offset: 1, color: 'rgba(30, 41, 59, 0.07)' }
              ]
            }
          },
          emphasis: { itemStyle: { color: 'rgba(30, 41, 59, 0.45)' } },
          data: trend.map((p) => p.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: 0.25,
          symbolSize: 7,
          lineStyle: { width: 2.6, color: '#2563eb' },
          itemStyle: { color: '#2563eb', borderColor: '#ffffff', borderWidth: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(37, 99, 235, 0.22)' },
                { offset: 1, color: 'rgba(37, 99, 235, 0.01)' }
              ]
            }
          },
          data: trend.map((p) => p.uniqueVisitors)
        },
        {
          name: '安装包下载',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          lineStyle: { width: 2, color: '#059669', type: 'dashed' },
          itemStyle: { color: '#059669', borderColor: '#ffffff', borderWidth: 1.5 },
          data: trend.map((p) => p.downloads)
        }
      ]
    };
  }, [data]);

  // 3. ECharts 24-Hour Peak Distribution Chart (Highlight Peak Bar + Min-0 Monotone Curve)
  const hourlyOption = useMemo<EChartsOption>(() => {
    const hours = data?.hourlyTrend || [];
    const maxEv = Math.max(1, ...hours.map((h) => h.totalEvents));
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        padding: [10, 14],
        textStyle: { color: '#fafafa', fontSize: 12 },
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15, 118, 110, 0.06)' } }
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 14,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      grid: { top: 38, left: 36, right: 12, bottom: 26 },
      xAxis: {
        type: 'category',
        data: hours.map((h) => `${h.hour.slice(0, 2)}时`),
        axisLine: { lineStyle: { color: '#e4e4e7' } },
        axisTick: { show: false },
        axisLabel: { color: '#71717a', fontSize: 10.5, interval: 2 }
      },
      yAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f0ec', type: 'dashed' } },
        axisLabel: { color: '#71717a', fontSize: 10.5 }
      },
      series: [
        {
          name: '活跃事件',
          type: 'bar',
          barMaxWidth: 13,
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: (params) => {
              const v = Number(params.value || 0);
              if (v <= 0) return '#e2e8f0';
              if (v === maxEv) return '#d97706';
              return '#2563eb';
            }
          },
          data: hours.map((h) => h.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: false,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { width: 2, color: '#111215' },
          itemStyle: { color: '#111215' },
          data: hours.map((h) => h.uniqueVisitors)
        }
      ]
    };
  }, [data]);

  // 4. Device / OS / Browser / Resolution Portrait Donut (Centered Total + Structured Legend List)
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

  const portraitTotal = useMemo(
    () => activePortraitList.reduce((sum, item) => sum + item.count, 0),
    [activePortraitList]
  );

  const portraitOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        textStyle: { color: '#fafafa', fontSize: 12.5 },
        formatter: '{b}：<strong>{c}</strong>（{d}%）'
      },
      title: {
        text: String(portraitTotal),
        subtext: portraitTab === 'resolution' ? '分辨率样本' : '独立设备数',
        left: 'center',
        top: '38%',
        textStyle: { fontSize: 22, fontWeight: 700, color: '#111215' },
        subtextStyle: { fontSize: 11, color: '#71717a' },
        itemGap: 4
      },
      color: CHART_PALETTE,
      series: [
        {
          name: '访客设备画像',
          type: 'pie',
          radius: ['60%', '84%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: { borderRadius: 6, borderColor: '#ffffff', borderWidth: 2.5 },
          label: { show: false },
          data: activePortraitList.map((item) => ({ name: item.label, value: item.count }))
        }
      ]
    };
  }, [activePortraitList, portraitTotal, portraitTab]);

  // Referrer channels derived summary
  const referrerItems = data?.referrerStats || [];
  const referrerTotal = useMemo(
    () => Math.max(1, referrerItems.reduce((sum, item) => sum + item.count, 0)),
    [referrerItems]
  );

  // Funnel stages derived values
  const funnelItems = data?.funnelStats || [];
  const funnelTop = Math.max(1, funnelItems[0]?.count || 1);

  // Action stats derived values (clean Chinese labels guaranteed)
  const actionItems = useMemo(() => {
    const raw = data?.actionStats || [];
    const merged = new Map<string, number>();
    for (const item of raw) {
      const label = humanizeActionLabel(item.label);
      merged.set(label, (merged.get(label) || 0) + item.count);
    }
    return Array.from(merged.entries())
      .map(([label, count]) => ({ key: label, label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  }, [data]);

  const totalActionCount = useMemo(
    () => Math.max(1, actionItems.reduce((sum, item) => sum + item.count, 0)),
    [actionItems]
  );

  return (
    <div className="admin-stack">
      {/* Executive Page Header */}
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon" data-tone="celadon">
            <IconGlobe size={20} />
          </span>
          <div>
            <h1 className="admin-hero-title">访客洞察与全国地域可视化大屏</h1>
            <p className="admin-hero-sub">
              实时呈现全国访客热力、终端环境画像、访问渠道、页面停留与转化路径，数据全部源自真实访问记录
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <div className="admin-segmented" role="group" aria-label="统计时间范围">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                type="button"
                className="admin-segmented-btn"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
              >
                近 {d} 天
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={filteredVisits.length === 0 && (data?.provinceStats || []).length === 0}
            onClick={handleExportExcel}
          >
            <IconSheet size={15} />
            <span>导出精美 Excel</span>
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => load(days, selectedProvince)}>
            刷新数据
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
      </header>

      {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}

      {/* 6 Clean Enterprise KPI Cards (Animated CountUp + Real Deltas, Zero Stripes/Dots) */}
      <div className="admin-kpi-grid admin-kpi-grid-3" role="region" aria-label="访客规模核心指标">
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>累计独立访客</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={data?.summary.totalUniqueUsers ?? 0} /></div>
          <div className="admin-kpi-sub">累计产生 {data?.summary.totalEvents ?? 0} 次访问与功能互动</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head">
            <span>今日活跃访客</span>
            <DeltaTag current={data?.summary.todayUniqueUsers ?? 0} previous={data?.summary.yesterdayUniqueUsers ?? 0} />
          </div>
          <div className="admin-kpi-value"><AnimatedNumber value={data?.summary.todayUniqueUsers ?? 0} /></div>
          <div className="admin-kpi-sub">今日共产生 {data?.summary.todayEvents ?? 0} 次操作事件</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>近七日活跃与回访</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={data?.summary.weekUniqueUsers ?? 0} /></div>
          <div className="admin-kpi-sub">多次回访占比 {data?.summary.returnVisitorRate ?? 0}%</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>平均页面停留时长</span></div>
          <div className="admin-kpi-value">{formatDwell(data?.summary.avgDwellSec)}</div>
          <div className="admin-kpi-sub">按访客真实离页心跳自动计算</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head">
            <span>工具体验与安装包下载</span>
            <DeltaTag current={data?.summary.todayDownloads ?? 0} previous={data?.summary.yesterdayDownloads ?? 0} label="今日下载" />
          </div>
          <div className="admin-kpi-value"><AnimatedNumber value={(data?.summary.toolUses ?? 0) + (data?.summary.totalDownloads ?? 0)} /></div>
          <div className="admin-kpi-sub">
            工具与互传 {data?.summary.toolUses ?? 0} 次 · 下载 {data?.summary.totalDownloads ?? 0} 次
          </div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>覆盖全国省份与地区</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={data?.summary.provinceCount ?? 0} /></div>
          <div className="admin-kpi-sub">自动归并省市行政区与宽带运营商</div>
        </article>
      </div>

      {/* Visual Row 1: Interactive China Choropleth Map + Province Leaderboard */}
      <div className="viz-grid-map">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">全国访客地理热力地图</h2>
              <p className="admin-card-sub">支持滚轮缩放与拖拽，点击任意省份即可联动筛选右侧排行与明细表</p>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span className="admin-card-pill admin-card-pill-celadon">
                已覆盖 {data?.summary.provinceCount ?? 0} 个省份
              </span>
              {selectedProvince && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedProvince('')}>
                  已选：{selectedProvince} · 清除
                </button>
              )}
            </div>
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

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">省级活跃排行</h2>
              <p className="admin-card-sub">与左侧热力地图实时双向联动</p>
            </div>
            {selectedProvince ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedProvince('')}>
                查看全国
              </button>
            ) : (
              <span className="admin-card-pill">共 {(data?.provinceStats || []).length} 个地区</span>
            )}
          </div>

          <div style={{ display: 'grid', gap: 8, maxBlockSize: 380, overflowY: 'auto', paddingInlineEnd: 4 }}>
            {(data?.provinceStats || []).map((p, idx) => {
              const pct = Math.max(6, Math.round((p.uniqueVisitors / maxProvUV) * 100));
              const active = selectedProvince === p.province;
              return (
                <button
                  key={p.province}
                  type="button"
                  className="admin-prov-btn"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setSelectedProvince(active ? '' : p.province)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
                      <span className="admin-hot-rank" data-rank={idx < 3 ? idx + 1 : undefined}>
                        {idx + 1}
                      </span>
                      <span>{p.province}</span>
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
                        background: idx === 0 ? 'var(--brand-celadon)' : idx === 1 ? '#111215' : '#64748b'
                      }}
                    />
                  </div>
                </button>
              );
            })}
            {!loading && (data?.provinceStats || []).length === 0 && (
              <div className="admin-empty-state">
                暂无地域统计数据，访客打开官网或客户端后将实时解析归属省份
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Visual Row 2: Multi-Day Composite Trend + 24-Hour Peak Distribution */}
      <div className="viz-grid-map">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">近 {days} 日访客、操作与下载趋势</h2>
              <p className="admin-card-sub">按北京时间自然日聚合，悬停查看每日独立访客与下载转化</p>
            </div>
            <span className="admin-card-pill">
              窗口合计 {trendWindowSummary.totalEvents} 次操作 · {trendWindowSummary.totalDownloads} 次下载
            </span>
          </div>
          <EChartCanvas option={trendOption} height={272} ariaLabel="近多日独立访客与操作趋势图" />
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">全天 24 小时访问高峰分布</h2>
              <p className="admin-card-sub">赤陶色柱体自动标出全天最高活跃时段，便于选择发版窗口</p>
            </div>
            <span className="admin-card-pill admin-card-pill-celadon">
              高峰 {peakHourSummary.hour} · {peakHourSummary.totalEvents} 次
            </span>
          </div>
          <EChartCanvas option={hourlyOption} height={272} ariaLabel="全天24小时访问高峰分布图" />
        </section>
      </div>

      {/* Visual Row 3: Device Portrait + Referrer Channels + Architectural Conversion Funnel */}
      <div className="admin-viz-triple">
        {/* Card A: Visitor Portrait (Center Total Donut + Crisp Structured Rows) */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">访客设备与环境画像</h2>
              <p className="admin-card-sub">支持按系统、浏览器、终端与屏幕尺寸切换</p>
            </div>
            <div className="admin-segmented" role="tablist" aria-label="画像维度切换">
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
                  role="tab"
                  aria-selected={portraitTab === key}
                  className="admin-segmented-btn"
                  onClick={() => setPortraitTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {activePortraitList.length > 0 ? (
            <div className="admin-portrait-layout">
              <EChartCanvas option={portraitOption} height={176} ariaLabel="访客设备与系统分布图" />
              <div className="admin-portrait-list">
                {activePortraitList.slice(0, 5).map((item, idx) => {
                  const pct = portraitTotal > 0 ? Math.round((item.count / portraitTotal) * 1000) / 10 : 0;
                  const color = CHART_PALETTE[idx % CHART_PALETTE.length];
                  return (
                    <div key={item.key} className="admin-portrait-row">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 500, minInlineSize: 0 }}>
                          <span style={{ inlineSize: 8, blockSize: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                        </span>
                        <span className="tabular" style={{ color: 'var(--ink-secondary)', flexShrink: 0 }}>
                          <strong style={{ color: 'var(--ink-primary)' }}>{item.count}</strong> · {pct}%
                        </span>
                      </div>
                      <div className="progress-track" style={{ blockSize: 4 }}>
                        <div className="progress-fill" style={{ width: `${Math.max(4, pct)}%`, background: color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="admin-empty-state">等待访客接入后自动生成画像</div>
          )}
        </section>

        {/* Card B: Referrer Channels (Proportional Stacked Showcase + Ranked Rows, Zero Empty Void) */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">访问来源渠道分析</h2>
              <p className="admin-card-sub">自动归类直接访问、代码仓库、搜索引擎与社交分享</p>
            </div>
            <span className="admin-card-pill">{referrerItems.length} 个来源</span>
          </div>

          {referrerItems.length > 0 ? (
            <div style={{ display: 'grid', gap: 14 }}>
              <div className="admin-channel-highlight">
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 11.5, color: '#0f766e', fontWeight: 600 }}>主力访问来源</span>
                  <strong style={{ fontSize: 16, color: 'var(--ink-primary)' }}>{referrerItems[0].label}</strong>
                </div>
                <div style={{ textAlign: 'end' }}>
                  <div className="tabular" style={{ fontSize: 22, fontWeight: 700, color: '#0f766e', lineHeight: 1.1 }}>
                    {Math.round((referrerItems[0].count / referrerTotal) * 1000) / 10}%
                  </div>
                  <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                    共 {referrerItems[0].count} 次访问
                  </div>
                </div>
              </div>

              <div className="admin-channel-stacked" role="img" aria-label="来源渠道占比条">
                {referrerItems.map((item, idx) => {
                  const pct = Math.max(3, (item.count / referrerTotal) * 100);
                  return (
                    <div
                      key={item.key}
                      title={`${item.label}：${item.count} 次`}
                      style={{
                        width: `${pct}%`,
                        background: CHART_PALETTE[idx % CHART_PALETTE.length],
                        borderRadius: 999
                      }}
                    />
                  );
                })}
              </div>

              <div className="admin-channel-list">
                {referrerItems.slice(0, 6).map((item, idx) => {
                  const pct = Math.round((item.count / referrerTotal) * 1000) / 10;
                  const color = CHART_PALETTE[idx % CHART_PALETTE.length];
                  return (
                    <div key={item.key} className="admin-channel-row">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minInlineSize: 0 }}>
                        <span style={{ inlineSize: 9, blockSize: 9, borderRadius: 3, background: color, flexShrink: 0 }} />
                        <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.label}
                        </span>
                      </span>
                      <span className="tabular" style={{ flexShrink: 0, color: 'var(--ink-secondary)', fontSize: 12.5 }}>
                        <strong style={{ color: 'var(--ink-primary)' }}>{item.count}</strong> 次 · {pct}%
                      </span>
                    </div>
                  );
                })}
              </div>

              {referrerItems.length <= 2 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 8,
                    paddingBlockStart: 8,
                    borderBlockStart: '1px solid rgba(17, 18, 21, 0.06)'
                  }}
                >
                  {[
                    ['老访客回访占比', `${data?.summary.returnVisitorRate ?? 0}%`],
                    ['平均页面停留', formatDwell(data?.summary.avgDwellSec)],
                    ['覆盖省份数量', `${data?.summary.provinceCount ?? 0} 个`],
                    ['工具与下载互动', `${(data?.summary.toolUses ?? 0) + (data?.summary.totalDownloads ?? 0)} 次`]
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#f9f8f5',
                        border: '1px solid rgba(17, 18, 21, 0.05)',
                        display: 'grid',
                        gap: 3
                      }}
                    >
                      <span style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>{k}</span>
                      <strong className="tabular" style={{ fontSize: 15, color: 'var(--ink-primary)' }}>{v}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="admin-empty-state">暂无来源渠道记录</div>
          )}
        </section>

        {/* Card C: Custom Architectural Conversion Funnel (Zero Text Clipping + Step Conversion Rates) */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">访客使用转化漏斗</h2>
              <p className="admin-card-sub">追踪从打开官网到深度互动、使用互传与下载安装的完整转化</p>
            </div>
            {funnelItems.length >= 4 && funnelTop > 0 && (
              <span className="admin-card-pill admin-card-pill-celadon">
                总转化 {Math.round((funnelItems[3].count / funnelTop) * 1000) / 10}%
              </span>
            )}
          </div>

          <div className="admin-funnel" role="list" aria-label="访客使用转化漏斗">
            {funnelItems.map((stage, idx) => {
              const overallPct = Math.round((stage.count / funnelTop) * 1000) / 10;
              const prevCount = idx > 0 ? funnelItems[idx - 1].count : stage.count;
              const stepPct = prevCount > 0 ? Math.min(100, Math.round((stage.count / prevCount) * 1000) / 10) : 0;
              const color = FUNNEL_COLORS[idx % FUNNEL_COLORS.length];
              return (
                <div key={stage.key} role="listitem" style={{ display: 'grid', gap: 4 }}>
                  {idx > 0 && (
                    <div className="admin-funnel-connector">
                      <span>↓ 较上一环节转化 {stepPct}%</span>
                    </div>
                  )}
                  <div className="admin-funnel-item">
                    <div className="admin-funnel-row">
                      <span className="admin-funnel-label">
                        <span className="admin-funnel-step-num" style={{ background: color }}>
                          {idx + 1}
                        </span>
                        <span>{stage.label}</span>
                      </span>
                      <span className="tabular" style={{ fontSize: 12.5, color: 'var(--ink-secondary)', flexShrink: 0 }}>
                        <strong style={{ color: 'var(--ink-primary)', fontSize: 14 }}>{stage.count}</strong> 人 · {overallPct}%
                      </span>
                    </div>
                    <div className="admin-funnel-track">
                      <div
                        className="admin-funnel-bar"
                        style={{
                          width: `${stage.count > 0 ? Math.max(8, overallPct) : 0}%`,
                          background: color
                        }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Hot Pages & Feature Usage Leaderboard (100% Chinese, Overflow-Proof) */}
      {actionItems.length > 0 && (
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">热门页面与在线功能使用排行</h2>
              <p className="admin-card-sub">自动归并相同功能的访问与下载路径，直观展示最受访客欢迎的核心能力</p>
            </div>
            <span className="admin-card-pill">前 {actionItems.length} 项热门行为</span>
          </div>

          <div className="admin-hot-grid">
            {actionItems.map((act, idx) => {
              const top = Math.max(1, actionItems[0]?.count || 1);
              const barPct = Math.max(6, Math.round((act.count / top) * 100));
              const sharePct = Math.round((act.count / totalActionCount) * 1000) / 10;
              return (
                <div key={act.key} className="admin-hot-card">
                  <div className="admin-hot-top">
                    <span className="admin-hot-rank" data-rank={idx < 3 ? idx + 1 : undefined}>
                      {idx + 1}
                    </span>
                    <span className="admin-hot-name" title={act.label}>
                      {act.label}
                    </span>
                  </div>
                  <div className="admin-hot-meta">
                    <span>
                      <strong style={{ color: 'var(--ink-primary)', fontSize: 15 }}>{act.count}</strong> 次
                    </span>
                    <span>占比 {sharePct}%</span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 5 }}>
                    <div
                      className="progress-fill"
                      style={{
                        width: `${barPct}%`,
                        background: idx === 0 ? 'var(--brand-celadon)' : idx === 1 ? '#111215' : idx === 2 ? '#c2410c' : '#64748b'
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Rich Real-Time Visitor Details Table */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">
              实时访客明细与设备画像（{filteredVisits.length}）
              {selectedProvince ? ` · ${selectedProvince}` : ''}
            </h2>
            <p className="admin-card-sub">点击任意访客行即可打开完整硬件、分辨率、时区、网络与来访频次详情</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="input"
              style={{ inlineSize: 260, maxInlineSize: '100%' }}
              placeholder="搜索地址、省市、系统、浏览器或行为..."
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
              {filteredVisits.map((v) => {
                const actionLabel = humanizeActionLabel(v.actionDetail || v.path, v.eventType);
                return (
                  <tr key={v.id} style={{ cursor: 'pointer' }} onClick={() => setDetailVisit(v)}>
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
                        {v.browserName || '未知浏览器'}
                        {v.deviceModel ? ` · ${v.deviceModel}` : ''}
                      </div>
                    </td>
                    <td data-label="分辨率与网络">
                      <div className="tabular" style={{ fontSize: 12.5 }}>{v.screenRes || '未上报'}</div>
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
                      <div style={{ fontSize: 12.5, fontWeight: 500 }}>{actionLabel}</div>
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
                );
              })}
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
                  ['触发事件类型', EVENT_LABELS[detailVisit.eventType] || detailVisit.eventType],
                  ['访问页面与功能', humanizeActionLabel(detailVisit.actionDetail || detailVisit.path, detailVisit.eventType)]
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
                    border: `1px solid ${selected ? 'var(--brand-celadon)' : 'var(--border-hairline)'}`,
                    background: selected ? '#f0fdfa' : '#ffffff',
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
