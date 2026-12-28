import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { api, formatLocalTime, type AnalyticsOverview, type RecentVisitInfo } from '../../api/client';
import {
  CHINA_PROVINCE_COORDS,
  EChartCanvas,
  toChinaMapShortName,
  toFullProvinceName
} from '../../components/EChartCanvas';
import { IconGlobe, IconSheet } from '../../components/Icons';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { copyTextReliable } from '../../protocol/clipboard';
import {
  AdminSlideDrawer,
  AnimatedNumber,
  DeltaTag,
  useAdminTheme,
  useDialogLightDismiss
} from './AdminWidgets';
import { useAdminLive } from './AdminLiveContext';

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

type CleanupMode = 'all' | 'older_7' | 'older_30' | 'ip';
type PortraitTab = 'client' | 'os' | 'browser' | 'resolution';
type VisitFilterKey = 'all' | 'web' | 'download' | 'transfer' | 'android';
type VisitSortKey = 'time' | 'province' | 'dwell' | 'count';

const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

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
  if (s.includes('download=') || s.startsWith('/dl/') || (s.includes('/releases/') && s.includes('/download'))) {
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

function formatGeoLocation(v: RecentVisitInfo): string {
  const parts = [v.province || '解析中'];
  if (v.city && v.city !== v.province) parts.push(v.city);
  if (v.isp) parts.push(v.isp);
  return parts.join(' · ');
}

export function AnalyticsPanel() {
  const theme = useAdminTheme();
  const live = useAdminLive();
  const [days, setDays] = useState<number>(14);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [visitFilter, setVisitFilter] = useState<VisitFilterKey>('all');
  const [sortKey, setSortKey] = useState<VisitSortKey>('time');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);

  const [portraitTab, setPortraitTab] = useState<PortraitTab>('os');
  const [mapShowPulse, setMapShowPulse] = useState(true);
  const [mapShowAllLabels, setMapShowAllLabels] = useState(false);
  const [mapResetSeq, setMapResetSeq] = useState(0);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [detailVisit, setDetailVisit] = useState<RecentVisitInfo | null>(null);
  const [trajectory, setTrajectory] = useState<RecentVisitInfo[]>([]);
  const [trajLoading, setTrajLoading] = useState(false);

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>('all');
  const [targetIp, setTargetIp] = useState('');
  const [clearGeoCache, setClearGeoCache] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dialogError, setDialogError] = useState('');

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const reqSeqRef = useRef(0);
  const dialogTitleId = useId();
  const clearGeoSwitchId = useId();
  const targetIpInputId = useId();

  useDialogLightDismiss(dialogRef, clearDialogOpen, () => setClearDialogOpen(false));

  const load = (d = days, prov = selectedProvince, silent = false) => {
    const seq = ++reqSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError('');
    }
    api
      .adminAnalytics(d, prov)
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        setData(res);
        setError('');
        if (!silent) {
          setSelectedIds([]);
        } else {
          // Preserve checked boxes on live auto-refresh; prune only deleted rows
          const validIds = new Set((res.recentVisits || []).map((v) => v.id));
          setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
        }
      })
      .catch((err) => {
        if (seq !== reqSeqRef.current) return;
        if (!silent) setError(err instanceof Error ? err.message : '加载访客与地域数据失败');
      })
      .finally(() => {
        if (seq === reqSeqRef.current && !silent) setLoading(false);
      });
  };

  useEffect(() => {
    load(days, selectedProvince, false);
  }, [days, selectedProvince]);

  // Automatic silent real-time refresh whenever SSE / heartbeat signals new visit, download, or GeoIP update
  useEffect(() => {
    if (live.ticks.analytics === 0) return;
    load(days, selectedProvince, true);
  }, [live.ticks.analytics]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (clearDialogOpen && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!clearDialogOpen && el.open) {
      el.close();
    }
  }, [clearDialogOpen]);

  // Fetch chronological visitor trajectory whenever the portrait drawer opens
  useEffect(() => {
    if (!detailVisit) {
      setTrajectory([]);
      return;
    }
    let cancelled = false;
    setTrajLoading(true);
    api
      .adminVisitorTrajectory(detailVisit.visitorHash, detailVisit.ip, 80)
      .then((res) => {
        if (!cancelled) setTrajectory(res.visits || []);
      })
      .catch(() => {
        if (!cancelled) setTrajectory([]);
      })
      .finally(() => {
        if (!cancelled) setTrajLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailVisit?.id, detailVisit?.visitorHash, detailVisit?.ip]);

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
    const matched = list.filter((v) => {
      if (selectedProvince && v.province !== selectedProvince) return false;
      if (visitFilter === 'web' && v.eventType !== 'web_visit' && v.eventType !== 'tool_use') return false;
      if (visitFilter === 'download' && v.eventType !== 'apk_download' && v.eventType !== 'download_click') return false;
      if (visitFilter === 'transfer' && v.eventType !== 'signal_connect' && v.eventType !== 'transfer_enter' && v.eventType !== 'relay_connect') return false;
      if (visitFilter === 'android' && v.clientType !== 'android' && v.eventType !== 'app_launch') return false;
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

    const factor = sortDir === 'asc' ? 1 : -1;
    return matched.slice().sort((a, b) => {
      switch (sortKey) {
        case 'province':
          return factor * zhCollator.compare(a.province || '', b.province || '');
        case 'dwell':
          return factor * ((a.dwellSec ?? 0) - (b.dwellSec ?? 0));
        case 'count':
          return factor * ((a.visitCount ?? 1) - (b.visitCount ?? 1));
        case 'time':
        default:
          return factor * (a.id - b.id);
      }
    });
  }, [data, selectedProvince, visitFilter, searchQuery, sortKey, sortDir]);

  const toggleSort = (key: VisitSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const allVisibleSelected =
    filteredVisits.length > 0 && filteredVisits.every((v) => selectedIds.includes(v.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredVisits.map((v) => v.id));
    }
  };

  const toggleSelectRow = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!window.confirm(`确认批量删除已勾选的 ${selectedIds.length} 条访问记录吗？删除后无法恢复。`)) return;
    setBatchDeleting(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminBatchDeleteVisits(selectedIds);
      setSelectedIds([]);
      setNotice(`已批量删除 ${res.deleted} 条访客记录`);
      load(days, selectedProvince);
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量删除失败');
    } finally {
      setBatchDeleting(false);
    }
  };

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

  const handleCopyIP = async (ip: string) => {
    const ok = await copyTextReliable(ip);
    if (ok) setNotice(`已复制来源地址 ${ip}`);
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

  const [c1, c2, c3, c4, c5] = theme.series;
  const chartPalette = [c1, c2, c3, c4, c5, '#a1a1aa'];
  const funnelColors = [c1, c3, c4, c2];
  const maxProvUV = Math.max(1, ...(data?.provinceStats || []).map((p) => p.uniqueVisitors));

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

  // 1. Flagship Architectural China 34-Province Choropleth + Pulsing Beacons
  const mapAnalysis = useMemo(() => {
    const provStats = data?.provinceStats || [];
    const statByShort = new Map<string, { full: string; uv: number; events: number; share: number }>();
    let domesticCount = 0;
    let overseasCount = 0;
    let topDomestic: { full: string; short: string; uv: number; events: number; share: number } | null = null;
    let selectedStat: { full: string; uv: number; events: number; share: number } | null = null;

    for (const p of provStats) {
      if (selectedProvince && p.province === selectedProvince) {
        selectedStat = { full: p.province, uv: p.uniqueVisitors, events: p.events, share: p.sharePercent };
      }
      const short = toChinaMapShortName(p.province);
      if (short && CHINA_PROVINCE_COORDS[short]) {
        domesticCount += 1;
        statByShort.set(short, {
          full: p.province,
          uv: p.uniqueVisitors,
          events: p.events,
          share: p.sharePercent
        });
        if (!topDomestic || p.uniqueVisitors > topDomestic.uv) {
          topDomestic = {
            full: p.province,
            short,
            uv: p.uniqueVisitors,
            events: p.events,
            share: p.sharePercent
          };
        }
      } else if (p.province.startsWith('海外') || p.province === '未知地区') {
        overseasCount += 1;
      }
    }

    const maxDomesticUV = Math.max(5, ...Array.from(statByShort.values()).map((s) => s.uv));
    const t2 = maxDomesticUV <= 20 ? 5 : Math.max(5, Math.round(maxDomesticUV * 0.22));
    const t3 = maxDomesticUV <= 20 ? 12 : Math.max(t2 + 3, Math.round(maxDomesticUV * 0.55));

    const palette =
      theme.id === 'pine-ink'
        ? {
            empty: '#fbfcfa',
            border: '#d3dbd7',
            tiers: ['#fbfcfa', '#d6e5de', '#95bfb0', '#4d8775', '#234f42'] as const,
            pulse: '#234f42',
            pulseRing: 'rgba(35, 79, 66, 0.34)',
            hover: '#1b3f35',
            hoverGlow: 'rgba(35, 79, 66, 0.28)',
            selected: '#18362d',
            badgeCount: '#234f42'
          }
        : theme.id === 'zinc-mono'
          ? {
              empty: '#fcfcfd',
              border: '#d9d9de',
              tiers: ['#fcfcfd', '#e4e4e7', '#bebec6', '#767680', '#3f3f46'] as const,
              pulse: '#27272a',
              pulseRing: 'rgba(39, 39, 42, 0.28)',
              hover: '#27272a',
              hoverGlow: 'rgba(24, 24, 27, 0.22)',
              selected: '#18181b',
              badgeCount: '#18181b'
            }
          : {
              empty: '#fcfbf8',
              border: '#dad6cc',
              tiers: ['#fcfbf8', '#f0dec9', '#dfa67e', '#c96b42', '#9a3e20'] as const,
              pulse: '#c25934',
              pulseRing: 'rgba(194, 89, 52, 0.35)',
              hover: '#863318',
              hoverGlow: 'rgba(154, 62, 32, 0.30)',
              selected: '#7a2d14',
              badgeCount: '#a84220'
            };

    const legendItems = [
      { label: '暂无', color: palette.tiers[0] },
      { label: '1–2', color: palette.tiers[1] },
      { label: `3–${t2}`, color: palette.tiers[2] },
      { label: `${t2 + 1}–${t3}`, color: palette.tiers[3] },
      { label: `${t3 + 1}+`, color: palette.tiers[4] }
    ];

    return {
      statByShort,
      domesticCount,
      overseasCount,
      topDomestic,
      selectedStat,
      t2,
      t3,
      palette,
      legendItems
    };
  }, [data, selectedProvince, theme.id]);

  const chinaMapOption = useMemo<EChartsOption>(() => {
    const { statByShort, t2, t3, palette } = mapAnalysis;

    const mapData = Array.from(statByShort.entries()).map(([short, s]) => ({
      name: short,
      value: s.uv,
      selected: selectedProvince === s.full,
      fullProvince: s.full,
      events: s.events,
      share: s.share,
      itemStyle: {
        borderColor: '#ffffff',
        borderWidth: 1.25
      }
    }));

    const activeBeacons = Array.from(statByShort.entries())
      .filter(([, s]) => s.uv > 0)
      .sort((a, b) => b[1].uv - a[1].uv)
      .map(([short, s], idx) => {
        const coord = CHINA_PROVINCE_COORDS[short];
        return {
          name: short,
          value: [coord[0], coord[1], s.uv],
          fullProvince: s.full,
          uv: s.uv,
          events: s.events,
          share: s.share,
          rank: idx + 1
        };
      });

    const allLabelPoints = Object.entries(CHINA_PROVINCE_COORDS).map(([short, coord]) => {
      const st = statByShort.get(short);
      const isDarkFill = Boolean(st && st.uv > t2) || selectedProvince === toFullProvinceName(short);
      return {
        name: short,
        value: [coord[0], coord[1], st?.uv ?? 0],
        label: {
          color: isDarkFill ? '#ffffff' : '#52525b',
          fontWeight: st && st.uv > 0 ? 600 : 500,
          textBorderColor: isDarkFill ? 'rgba(24, 24, 27, 0.35)' : 'rgba(255, 255, 255, 0.85)',
          textBorderWidth: 1.5
        }
      };
    });

    const series: NonNullable<EChartsOption['series']> = [
      {
        name: '全国地域分布',
        type: 'map',
        geoIndex: 0,
        data: mapData
      }
    ];

    if (mapShowPulse && activeBeacons.length > 0) {
      series.push({
        name: '活跃热点',
        type: 'effectScatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        zlevel: 2,
        rippleEffect: {
          brushType: 'stroke',
          scale: 4.1,
          period: 4.6,
          number: 2
        },
        symbol: 'circle',
        symbolSize: (val: unknown) => {
          const arr = Array.isArray(val) ? val : [];
          const uv = Number(arr[2] || 1);
          return Math.max(7, Math.min(15, Math.round(6 + Math.sqrt(uv) * 1.75)));
        },
        itemStyle: {
          color: palette.pulse,
          borderColor: '#ffffff',
          borderWidth: 1.8,
          shadowBlur: 10,
          shadowColor: palette.pulseRing
        },
        emphasis: {
          scale: 1.25
        },
        label: {
          show: !mapShowAllLabels,
          position: 'top',
          distance: 7,
          formatter: (params: unknown) => {
            const p = params as {
              name?: string;
              data?: { uv?: number; rank?: number };
            };
            if (!p.data || (p.data.rank ?? 99) > 6) return '';
            return `{prov|${p.name ?? ''}} {cnt|${p.data.uv ?? 0}}`;
          },
          backgroundColor: 'rgba(255, 255, 255, 0.94)',
          borderColor: 'rgba(24, 24, 27, 0.12)',
          borderWidth: 1,
          borderRadius: 6,
          padding: [3, 7],
          shadowBlur: 8,
          shadowColor: 'rgba(24, 24, 27, 0.08)',
          shadowOffsetY: 2,
          rich: {
            prov: {
              color: '#18181b',
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 14
            },
            cnt: {
              color: palette.badgeCount,
              fontSize: 11,
              fontWeight: 700,
              lineHeight: 14
            }
          }
        },
        labelLayout: {
          hideOverlap: true,
          moveOverlap: 'shiftY'
        },
        data: activeBeacons
      });
    }

    if (mapShowAllLabels) {
      series.push({
        name: '省份标签',
        type: 'scatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        zlevel: 3,
        silent: true,
        symbolSize: 0,
        tooltip: { show: false },
        label: {
          show: true,
          formatter: '{b}',
          position: 'inside',
          fontSize: 10.5
        },
        labelLayout: {
          hideOverlap: true
        },
        data: allLabelPoints
      });
    }

    const selectedShort = selectedProvince ? toChinaMapShortName(selectedProvince) : '';
    const geoRegions: Array<Record<string, unknown>> = [
      {
        name: '南海诸岛',
        silent: true,
        itemStyle: {
          areaColor: '#faf9f5',
          borderColor: palette.border,
          borderWidth: 0.9
        },
        label: {
          show: true,
          fontSize: 9.5,
          color: '#8c8a82'
        }
      }
    ];
    if (selectedShort && CHINA_PROVINCE_COORDS[selectedShort]) {
      geoRegions.push({
        name: selectedShort,
        selected: true,
        itemStyle: {
          areaColor: palette.selected,
          borderColor: '#18181b',
          borderWidth: 1.8
        }
      });
    }

    return {
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: 'rgba(24, 24, 27, 0.95)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        borderWidth: 1,
        padding: [11, 15],
        extraCssText: 'border-radius: 10px; box-shadow: 0 12px 32px rgba(24,24,27,0.22);',
        textStyle: { color: '#fafaf9', fontSize: 12.5 },
        formatter: (params: unknown) => {
          const p = params as {
            name?: string;
            seriesType?: string;
            data?: { fullProvince?: string; value?: number | number[]; uv?: number; events?: number; share?: number };
          };
          const short = p.name || '';
          if (!short || short === '南海诸岛') return '';
          const lookup = statByShort.get(short);
          const label = p.data?.fullProvince || lookup?.full || toFullProvinceName(short);
          const uv = p.data?.uv ?? (typeof p.data?.value === 'number' ? p.data.value : lookup?.uv ?? 0);
          const events = p.data?.events ?? lookup?.events ?? 0;
          const share = p.data?.share ?? lookup?.share ?? 0;
          if (!uv) {
            return [
              `<div style="font-weight:600;font-size:13px;margin-bottom:3px">${label}</div>`,
              `<div style="color:#a1a1aa;font-size:12px">当前周期暂无访客记录</div>`
            ].join('');
          }
          return [
            `<div style="display:flex;align-items:center;gap:7px;margin-bottom:6px">`,
            `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${palette.tiers[3]}"></span>`,
            `<strong style="font-size:13.5px;letter-spacing:-0.01em">${label}</strong>`,
            `<span style="margin-left:auto;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,0.12);font-size:11px;color:#e4e4e7">${share}%</span>`,
            `</div>`,
            `<div style="display:flex;gap:14px;font-size:12px;color:#d4d4d8">`,
            `<span>独立访客 <strong style="color:#ffffff;font-size:13.5px">${uv}</strong> 人</span>`,
            `<span>互动操作 <strong style="color:#ffffff;font-size:13.5px">${events}</strong> 次</span>`,
            `</div>`,
            `<div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(255,255,255,0.1);font-size:11px;color:#a1a1aa">点击即可联动筛选右侧排行与明细表</div>`
          ].join('');
        }
      },
      visualMap: {
        type: 'piecewise',
        show: false,
        seriesIndex: 0,
        pieces: [
          { min: t3 + 1, color: palette.tiers[4] },
          { min: t2 + 1, max: t3, color: palette.tiers[3] },
          { min: 3, max: t2, color: palette.tiers[2] },
          { min: 1, max: 2, color: palette.tiers[1] },
          { value: 0, color: palette.tiers[0] }
        ]
      },
      geo: {
        map: 'china',
        roam: true,
        scaleLimit: { min: 0.85, max: 5 },
        aspectScale: 0.78,
        layoutCenter: ['53%', '52.5%'],
        layoutSize: '116%',
        selectedMode: 'single',
        label: { show: false },
        itemStyle: {
          areaColor: palette.empty,
          borderColor: palette.border,
          borderWidth: 1
        },
        emphasis: {
          label: {
            show: true,
            color: '#ffffff',
            fontWeight: 600,
            fontSize: 11,
            backgroundColor: 'rgba(24, 24, 27, 0.82)',
            padding: [3, 7],
            borderRadius: 5
          },
          itemStyle: {
            areaColor: palette.hover,
            borderColor: '#ffffff',
            borderWidth: 1.4
          }
        },
        select: {
          label: {
            show: true,
            color: '#ffffff',
            fontWeight: 600,
            fontSize: 11,
            backgroundColor: 'rgba(24, 24, 27, 0.88)',
            padding: [3, 7],
            borderRadius: 5
          },
          itemStyle: {
            areaColor: palette.selected,
            borderColor: '#18181b',
            borderWidth: 1.8
          }
        },
        regions: geoRegions
      },
      series
    };
  }, [mapAnalysis, selectedProvince, mapShowPulse, mapShowAllLabels]);

  // 2. Multi-Day Trend Composite Chart
  const trendOption = useMemo<EChartsOption>(() => {
    const trend = data?.dailyTrend || [];
    return {
      color: [c1, c3],
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        padding: [10, 14],
        textStyle: { color: '#fafaf9', fontSize: 12.5 },
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(24, 24, 27, 0.04)' } }
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 16,
        textStyle: { color: theme.muted, fontSize: 12 }
      },
      grid: { top: 38, left: 40, right: 16, bottom: trend.length > 14 ? 46 : 26 },
      dataZoom:
        trend.length > 14
          ? [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 4, borderColor: theme.border }]
          : undefined,
      xAxis: {
        type: 'category',
        data: trend.map((p) => p.date.slice(5)),
        axisLine: { lineStyle: { color: theme.border } },
        axisTick: { show: false },
        axisLabel: { color: theme.muted, fontSize: 11 }
      },
      yAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        splitLine: { lineStyle: { color: theme.border, type: 'dashed' } },
        axisLabel: { color: theme.muted, fontSize: 11 }
      },
      series: [
        {
          name: '总访问与操作',
          type: 'bar',
          barMaxWidth: 20,
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: `${c1}26`
          },
          emphasis: { itemStyle: { color: `${c1}48` } },
          data: trend.map((p) => p.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: 0.25,
          symbolSize: 7,
          lineStyle: { width: 2.5, color: c1 },
          itemStyle: { color: c1, borderColor: '#ffffff', borderWidth: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `${c1}22` },
                { offset: 1, color: `${c1}02` }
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
          lineStyle: { width: 2, color: c2, type: 'dashed' },
          itemStyle: { color: c2, borderColor: '#ffffff', borderWidth: 1.5 },
          data: trend.map((p) => p.downloads)
        }
      ]
    };
  }, [data, c1, c2, theme.border, theme.muted]);

  // 3. 24-Hour Peak Distribution Chart (Highlight peak bar in theme secondary terracotta/accent)
  const hourlyOption = useMemo<EChartsOption>(() => {
    const hours = data?.hourlyTrend || [];
    const maxEv = Math.max(1, ...hours.map((h) => h.totalEvents));
    return {
      color: [c1, c3],
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        padding: [10, 14],
        textStyle: { color: '#fafaf9', fontSize: 12 },
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(24, 24, 27, 0.04)' } }
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 14,
        textStyle: { color: theme.muted, fontSize: 12 }
      },
      grid: { top: 38, left: 36, right: 12, bottom: 26 },
      xAxis: {
        type: 'category',
        data: hours.map((h) => `${h.hour.slice(0, 2)}时`),
        axisLine: { lineStyle: { color: theme.border } },
        axisTick: { show: false },
        axisLabel: { color: theme.muted, fontSize: 10.5, interval: 2 }
      },
      yAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        splitLine: { lineStyle: { color: theme.border, type: 'dashed' } },
        axisLabel: { color: theme.muted, fontSize: 10.5 }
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
              if (v <= 0) return theme.border;
              if (v === maxEv) return c2;
              return `${c1}b8`;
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
          lineStyle: { width: 2, color: c3 },
          itemStyle: { color: c3 },
          data: hours.map((h) => h.uniqueVisitors)
        }
      ]
    };
  }, [data, c1, c2, c3, theme.border, theme.muted]);

  // 4. Device / OS / Browser / Resolution Portrait Donut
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
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        textStyle: { color: '#fafaf9', fontSize: 12.5 },
        formatter: '{b}：<strong>{c}</strong>（{d}%）'
      },
      title: {
        text: String(portraitTotal),
        subtext: portraitTab === 'resolution' ? '分辨率样本' : '独立设备数',
        left: 'center',
        top: '38%',
        textStyle: { fontSize: 22, fontWeight: 700, color: theme.ink },
        subtextStyle: { fontSize: 11, color: theme.muted },
        itemGap: 4
      },
      color: chartPalette,
      series: [
        {
          name: '访客设备画像',
          type: 'pie',
          radius: ['60%', '84%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: { borderRadius: 5, borderColor: '#ffffff', borderWidth: 2 },
          label: { show: false },
          data: activePortraitList.map((item) => ({ name: item.label, value: item.count }))
        }
      ]
    };
  }, [activePortraitList, portraitTotal, portraitTab, chartPalette, theme.ink, theme.muted]);

  const referrerItems = data?.referrerStats || [];
  const referrerTotal = useMemo(
    () => Math.max(1, referrerItems.reduce((sum, item) => sum + item.count, 0)),
    [referrerItems]
  );
  const funnelItems = data?.funnelStats || [];
  const funnelTop = Math.max(1, funnelItems[0]?.count || 1);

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
      {/* Page Header */}
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconGlobe size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">访客洞察与全国地域可视化大屏</h1>
            <p className="admin-hero-sub">
              实时呈现全国访客热力、终端环境画像、访问渠道、页面停留与完整个人轨迹，数据全部源自真实访问记录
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
            <span>导出 Excel 表格</span>
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => load(days, selectedProvince)}>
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

      {/* 6 Clean KPI Cards */}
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
          <div className="admin-kpi-sub">已自动合并省市与港澳台行政区</div>
        </article>
      </div>

      {/* Visual Row 1: Interactive China Map + Zero-Clipping Province Leaderboard */}
      <div className="viz-grid-map">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">全国访客地理热力地图</h2>
              <p className="admin-card-sub">支持滚轮缩放与拖拽，点击任意省份即可联动筛选右侧排行与明细表</p>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span className="admin-card-pill admin-card-pill-celadon">
                覆盖 {data?.summary.provinceCount ?? 0} 个地区
              </span>
              {selectedProvince && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedProvince('')}>
                  已选：{selectedProvince} · 清除
                </button>
              )}
            </div>
          </div>

          <div className="admin-map-stage">
            {/* Top-Left Frosted Cartographic Insight HUD */}
            <div className="admin-map-hud-tl">
              {selectedProvince ? (
                <>
                  <div className="admin-map-hud-eyebrow">
                    <span>当前锁定地区</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ minBlockSize: 18, padding: '0 4px', fontSize: 11 }}
                      onClick={() => setSelectedProvince('')}
                    >
                      清除
                    </button>
                  </div>
                  <div className="admin-map-hud-main">
                    <span className="admin-map-hud-name">
                      <span
                        className="admin-map-pulse-dot"
                        style={{ background: mapAnalysis.palette.pulse }}
                      />
                      <span>{selectedProvince}</span>
                    </span>
                    {mapAnalysis.selectedStat && (
                      <span className="admin-map-hud-share">{mapAnalysis.selectedStat.share}%</span>
                    )}
                  </div>
                  <div className="admin-map-hud-stat">
                    {mapAnalysis.selectedStat
                      ? `${mapAnalysis.selectedStat.uv} 位独立访客 · ${mapAnalysis.selectedStat.events} 次互动`
                      : '当前周期暂无记录'}
                  </div>
                </>
              ) : mapAnalysis.topDomestic ? (
                <>
                  <div className="admin-map-hud-eyebrow">
                    <span>国内最活跃省份</span>
                  </div>
                  <div className="admin-map-hud-main">
                    <span className="admin-map-hud-name">
                      <span
                        className="admin-map-pulse-dot"
                        style={{ background: mapAnalysis.palette.pulse }}
                      />
                      <span>{mapAnalysis.topDomestic.full}</span>
                    </span>
                    <span className="admin-map-hud-share">{mapAnalysis.topDomestic.share}%</span>
                  </div>
                  <div className="admin-map-hud-stat">
                    {mapAnalysis.topDomestic.uv} 位独立访客 · {mapAnalysis.topDomestic.events} 次互动
                  </div>
                </>
              ) : (
                <>
                  <div className="admin-map-hud-eyebrow">
                    <span>全国地域分布</span>
                  </div>
                  <div className="admin-map-hud-stat">等待真实访客进入后实时点亮</div>
                </>
              )}
              <div className="admin-map-hud-divider" />
              <div className="admin-map-hud-foot">
                国内活跃 {mapAnalysis.domesticCount} 省{mapAnalysis.overseasCount > 0 ? ` · 海外来源 ${mapAnalysis.overseasCount} 地` : ''}
              </div>
            </div>

            {/* Top-Right Compact Map Controls */}
            <div className="admin-map-hud-tr" role="toolbar" aria-label="地图图层与视角控制">
              <button
                type="button"
                className="admin-map-hud-btn"
                aria-pressed={mapShowPulse}
                onClick={() => setMapShowPulse((v) => !v)}
              >
                热点脉冲
              </button>
              <button
                type="button"
                className="admin-map-hud-btn"
                aria-pressed={mapShowAllLabels}
                onClick={() => setMapShowAllLabels((v) => !v)}
              >
                全部省名
              </button>
              <button
                type="button"
                className="admin-map-hud-btn"
                onClick={() => setMapResetSeq((n) => n + 1)}
              >
                重置视角
              </button>
            </div>

            <div className="admin-map-canvas-wrap">
              <EChartCanvas
                option={chinaMapOption}
                height={430}
                needChinaMap={true}
                resetTrigger={mapResetSeq}
                ariaLabel="全国各省份访客分布交互地图"
                onChartClick={(params) => {
                  if (!params.name || params.name === '南海诸岛') return;
                  const full = toFullProvinceName(params.name);
                  setSelectedProvince((prev) => (prev === full ? '' : full));
                }}
              />
            </div>

            {/* Bottom-Left Tiered Horizontal Choropleth Scale */}
            <div className="admin-map-legend" aria-label="访客活跃梯度图例">
              <span className="admin-map-legend-title">独立访客</span>
              {mapAnalysis.legendItems.map((item) => (
                <span key={item.label} className="admin-map-legend-item">
                  <span className="admin-map-legend-swatch" style={{ background: item.color }} />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          </div>
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">省级活跃排行</h2>
              <p className="admin-card-sub">与左侧热力地图实时双向联动，点击可钻取该省明细</p>
            </div>
            {selectedProvince ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelectedProvince('')}>
                查看全国
              </button>
            ) : (
              <span className="admin-card-pill">共 {(data?.provinceStats || []).length} 个地区</span>
            )}
          </div>

          <div className="admin-prov-list">
            {(data?.provinceStats || []).map((p, idx) => {
              const pct = Math.max(5, Math.round((p.uniqueVisitors / maxProvUV) * 100));
              const active = selectedProvince === p.province;
              return (
                <button
                  key={p.province}
                  type="button"
                  className="admin-prov-btn"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setSelectedProvince(active ? '' : p.province)}
                >
                  <div className="admin-prov-row">
                    <span className="admin-prov-left">
                      <span className="admin-hot-rank" data-rank={idx < 3 ? idx + 1 : undefined}>
                        {idx + 1}
                      </span>
                      <span className="admin-prov-name" title={p.province}>
                        {p.province}
                      </span>
                    </span>
                    <span className="admin-prov-stat">
                      <strong style={{ color: 'var(--adm-ink)' }}>{p.uniqueVisitors}</strong> 人 · {p.events} 次（{p.sharePercent}%）
                    </span>
                  </div>
                  <div className="admin-prov-bar-track">
                    <div
                      style={{
                        blockSize: '100%',
                        borderRadius: 999,
                        width: `${pct}%`,
                        background: idx === 0 ? c2 : idx === 1 ? c1 : c3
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
              <p className="admin-card-sub">高亮柱体自动标出全天最高活跃时段，便于选择发版窗口</p>
            </div>
            <span className="admin-card-pill admin-card-pill-celadon">
              高峰 {peakHourSummary.hour} · {peakHourSummary.totalEvents} 次
            </span>
          </div>
          <EChartCanvas option={hourlyOption} height={272} ariaLabel="全天24小时访问高峰分布图" />
        </section>
      </div>

      {/* Visual Row 3: Device Portrait + Referrer Channels + Conversion Funnel */}
      <div className="admin-viz-triple">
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
                  const color = chartPalette[idx % chartPalette.length];
                  return (
                    <div key={item.key} className="admin-portrait-row">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 500, minInlineSize: 0 }}>
                          <span style={{ inlineSize: 8, blockSize: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                        </span>
                        <span className="tabular" style={{ color: 'var(--adm-ink-2)', flexShrink: 0 }}>
                          <strong style={{ color: 'var(--adm-ink)' }}>{item.count}</strong> · {pct}%
                        </span>
                      </div>
                      <div className="admin-prov-bar-track" style={{ blockSize: 4 }}>
                        <div style={{ blockSize: '100%', borderRadius: 999, width: `${Math.max(4, pct)}%`, background: color }} />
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

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">访问来源渠道分析</h2>
              <p className="admin-card-sub">自动归类直接访问、代码仓库、搜索引擎与社交分享</p>
            </div>
            <span className="admin-card-pill">{referrerItems.length} 个来源</span>
          </div>

          {referrerItems.length > 0 ? (
            <div style={{ display: 'grid', gap: 12 }}>
              <div className="admin-channel-highlight">
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', fontWeight: 600 }}>主力访问来源</span>
                  <strong style={{ fontSize: 16, color: 'var(--adm-ink)' }}>{referrerItems[0].label}</strong>
                </div>
                <div style={{ textAlign: 'end' }}>
                  <div className="tabular" style={{ fontSize: 22, fontWeight: 700, color: 'var(--adm-ink)', lineHeight: 1.1 }}>
                    {Math.round((referrerItems[0].count / referrerTotal) * 1000) / 10}%
                  </div>
                  <div className="tabular" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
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
                        background: chartPalette[idx % chartPalette.length],
                        borderRadius: 999
                      }}
                    />
                  );
                })}
              </div>

              <div className="admin-channel-list">
                {referrerItems.slice(0, 6).map((item, idx) => {
                  const pct = Math.round((item.count / referrerTotal) * 1000) / 10;
                  const color = chartPalette[idx % chartPalette.length];
                  return (
                    <div key={item.key} className="admin-channel-row">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minInlineSize: 0 }}>
                        <span style={{ inlineSize: 8, blockSize: 8, borderRadius: 3, background: color, flexShrink: 0 }} />
                        <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.label}
                        </span>
                      </span>
                      <span className="tabular" style={{ flexShrink: 0, color: 'var(--adm-ink-2)', fontSize: 12.5 }}>
                        <strong style={{ color: 'var(--adm-ink)' }}>{item.count}</strong> 次 · {pct}%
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
                    borderBlockStart: '1px solid var(--adm-border)'
                  }}
                >
                  {[
                    ['老访客回访占比', `${data?.summary.returnVisitorRate ?? 0}%`],
                    ['平均页面停留', formatDwell(data?.summary.avgDwellSec)],
                    ['覆盖地区数量', `${data?.summary.provinceCount ?? 0} 个`],
                    ['工具与下载互动', `${(data?.summary.toolUses ?? 0) + (data?.summary.totalDownloads ?? 0)} 次`]
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: 'var(--adm-surface-soft)',
                        border: '1px solid var(--adm-border)',
                        display: 'grid',
                        gap: 2
                      }}
                    >
                      <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{k}</span>
                      <strong className="tabular" style={{ fontSize: 14.5, color: 'var(--adm-ink)' }}>{v}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="admin-empty-state">暂无来源渠道记录</div>
          )}
        </section>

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
              const color = funnelColors[idx % funnelColors.length];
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
                      <span className="tabular" style={{ fontSize: 12.5, color: 'var(--adm-ink-2)', flexShrink: 0 }}>
                        <strong style={{ color: 'var(--adm-ink)', fontSize: 14 }}>{stage.count}</strong> 人 · {overallPct}%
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

      {/* Hot Pages & Feature Usage Leaderboard */}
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
                      <strong style={{ color: 'var(--adm-ink)', fontSize: 15 }}>{act.count}</strong> 次
                    </span>
                    <span>占比 {sharePct}%</span>
                  </div>
                  <div className="admin-prov-bar-track" style={{ blockSize: 5 }}>
                    <div
                      style={{
                        blockSize: '100%',
                        borderRadius: 999,
                        width: `${barPct}%`,
                        background: idx === 0 ? c1 : idx === 1 ? c2 : idx === 2 ? c3 : c4
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Rich Real-Time Visitor Table with Sorting, Filter Pills & Batch Delete */}
      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <div>
            <h2 className="admin-card-title">
              实时访客明细与设备画像（{filteredVisits.length}）
              {selectedProvince ? ` · ${selectedProvince}` : ''}
            </h2>
            <p className="admin-card-sub">支持列排序、按行为筛选、勾选批量删除，点击任意行从右侧展开完整历史轨迹</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="input"
              style={{ inlineSize: 230, maxInlineSize: '100%' }}
              placeholder="搜索地址、省市、系统或行为..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {selectedIds.length > 0 && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={batchDeleting}
                onClick={() => void handleBatchDelete()}
              >
                {batchDeleting ? '删除中...' : `批量删除已选（${selectedIds.length}）`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={(data?.summary.totalEvents ?? 0) === 0}
              onClick={() => openClearDialog('ip', searchQuery.trim())}
            >
              按地址清理
            </button>
          </div>
        </div>

        {/* Quick Filter Strip */}
        <div
          style={{
            padding: '10px 20px',
            borderBlockEnd: '1px solid var(--adm-border)',
            background: 'var(--adm-surface-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {(
              [
                ['all', '全部记录'],
                ['web', '官网与工具'],
                ['download', '下载安装包'],
                ['transfer', '互传与信令'],
                ['android', '安卓客户端']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn btn-sm ${visitFilter === k ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setVisitFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          {(selectedProvince || searchQuery || visitFilter !== 'all') && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minBlockSize: 26, fontSize: 12 }}
              onClick={() => {
                setSelectedProvince('');
                setSearchQuery('');
                setVisitFilter('all');
              }}
            >
              重置全部筛选
            </button>
          )}
        </div>

        <div tabIndex={0} role="region" aria-label="实时访客明细表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col" style={{ width: 42 }}>
                  <input
                    type="checkbox"
                    aria-label="全选当前访客记录"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                  />
                </th>
                <th scope="col" aria-sort={sortKey === 'time' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" className="admin-sort-btn" aria-description="点击排序" onClick={() => toggleSort('time')}>
                    <span>访问时间</span>
                    <span className="admin-sort-ind" aria-hidden="true">
                      {sortKey === 'time' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
                    </span>
                  </button>
                </th>
                <th scope="col" aria-sort={sortKey === 'province' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" className="admin-sort-btn" aria-description="点击排序" onClick={() => toggleSort('province')}>
                    <span>来源地址与归属地</span>
                    <span className="admin-sort-ind" aria-hidden="true">
                      {sortKey === 'province' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
                    </span>
                  </button>
                </th>
                <th scope="col">系统与浏览器</th>
                <th scope="col">分辨率与网络</th>
                <th scope="col">来源渠道</th>
                <th scope="col" aria-sort={sortKey === 'dwell' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" className="admin-sort-btn" aria-description="点击排序" onClick={() => toggleSort('dwell')}>
                    <span>停留时长</span>
                    <span className="admin-sort-ind" aria-hidden="true">
                      {sortKey === 'dwell' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
                    </span>
                  </button>
                </th>
                <th scope="col" aria-sort={sortKey === 'count' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" className="admin-sort-btn" aria-description="点击排序" onClick={() => toggleSort('count')}>
                    <span>触发行为</span>
                    <span className="admin-sort-ind" aria-hidden="true">
                      {sortKey === 'count' ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
                    </span>
                  </button>
                </th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredVisits.map((v) => {
                const actionLabel = humanizeActionLabel(v.actionDetail || v.path, v.eventType);
                const checked = selectedIds.includes(v.id);
                return (
                  <tr key={v.id} style={{ cursor: 'pointer' }} onClick={() => setDetailVisit(v)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`选择记录 #${v.id}`}
                        checked={checked}
                        onChange={() => toggleSelectRow(v.id)}
                      />
                    </td>
                    <th className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                      {formatLocalTime(v.createdAt).slice(5)}
                    </th>
                    <td data-label="来源地址与归属地">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{v.ip}</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ minBlockSize: 22, padding: '0 6px', fontSize: 11 }}
                          title="按此来源地址筛选"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSearchQuery(v.ip);
                          }}
                        >
                          筛选
                        </button>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                        {formatGeoLocation(v)}
                      </div>
                    </td>
                    <td data-label="系统与浏览器">
                      <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                        {v.osName || CLIENT_LABELS[v.clientType] || v.clientType}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                        {v.browserName || '未知浏览器'}
                        {v.deviceModel ? ` · ${v.deviceModel}` : ''}
                      </div>
                    </td>
                    <td data-label="分辨率与网络">
                      <div className="tabular" style={{ fontSize: 12.5 }}>{v.screenRes || '未上报'}</div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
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
                      <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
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
                          轨迹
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
                  <td colSpan={9} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 28 }}>
                    暂无匹配的访客记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Wide Slide-Over Visitor Portrait & Chronological Trajectory Drawer */}
      <AdminSlideDrawer
        open={Boolean(detailVisit)}
        title={detailVisit ? `访客完整画像与行为轨迹 · #${detailVisit.id}` : '访客详情'}
        subtitle={
          detailVisit
            ? `${formatLocalTime(detailVisit.createdAt)} · ${formatGeoLocation(detailVisit)}`
            : undefined
        }
        onClose={() => setDetailVisit(null)}
        footer={
          detailVisit ? (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleCopyIP(detailVisit.ip)}
              >
                复制来源地址
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setSearchQuery(detailVisit.ip);
                  setDetailVisit(null);
                }}
              >
                按此地址筛选列表
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  const target = detailVisit.ip;
                  if (!window.confirm(`确认封禁来源地址 ${target}（24 小时）吗？`)) return;
                  void api
                    .adminAddBlocklist({ ip: target, reason: '在访客大屏手动封禁异常来源', ttlHours: 24 })
                    .then(() => {
                      setNotice(`已封禁来源地址 ${target}（24 小时），可在「安全防护与告警」随时管理`);
                      setDetailVisit(null);
                    })
                    .catch((err) => {
                      setError(err instanceof Error ? err.message : '封禁来源地址失败');
                    });
                }}
              >
                封禁此地址
              </button>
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
            </>
          ) : undefined
        }
      >
        {detailVisit && (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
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
                ['同访客累计互动', `${detailVisit.visitCount || 1} 次`]
              ].map(([label, val]) => (
                <div
                  key={label}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: 'var(--adm-surface-soft)',
                    border: '1px solid var(--adm-border)',
                    display: 'grid',
                    gap: 3
                  }}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{label}</span>
                  <strong style={{ fontSize: 13, color: 'var(--adm-ink)', overflowWrap: 'anywhere' }}>{val}</strong>
                </div>
              ))}
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 14 }}>该访客历史访问与下载时间轴</strong>
                <span className="admin-card-pill">共 {trajectory.length} 条记录</span>
              </div>

              {trajLoading ? (
                <div className="admin-empty-state" style={{ padding: 18 }}>正在加载访客完整轨迹...</div>
              ) : trajectory.length > 0 ? (
                <div className="admin-timeline">
                  {trajectory.map((step) => (
                    <div key={step.id} className="admin-timeline-item">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13, color: 'var(--adm-ink)' }}>
                          {humanizeActionLabel(step.actionDetail || step.path, step.eventType)}
                        </strong>
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                          {formatLocalTime(step.createdAt).slice(5)}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-2)', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <span>{EVENT_LABELS[step.eventType] || step.eventType}</span>
                        <span>· {formatGeoLocation(step)}</span>
                        {step.dwellSec ? <span>· 停留 {formatDwell(step.dwellSec)}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="admin-empty-state" style={{ padding: 18 }}>暂无更多历史轨迹</div>
              )}
            </div>
          </>
        )}
      </AdminSlideDrawer>

      {/* Cleanup Confirmation Dialog */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (dialogRef.current) dialogRef.current.returnValue = '';
          setClearDialogOpen(false);
        }}
      >
        <div className="modal-header">
          <h2 id={dialogTitleId} style={{ fontSize: 18 }}>
            清理访客与归属地统计记录
          </h2>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--adm-ink-2)' }}>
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
                    borderRadius: 9,
                    border: `1.5px solid ${selected ? 'var(--adm-accent)' : 'var(--adm-border)'}`,
                    background: selected ? 'var(--adm-surface-soft)' : 'var(--adm-surface)',
                    cursor: 'pointer',
                    display: 'grid',
                    gap: 3
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--adm-ink)' }}>{opt.title}</span>
                  <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>{opt.desc}</span>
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
              <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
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
