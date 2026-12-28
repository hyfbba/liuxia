import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import {
  api,
  formatLocalTime,
  type AnalyticsOverview,
  type AnnouncementInfo,
  type AuditLogInfo,
  type DashboardData,
  type RuntimeSampleInfo
} from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { EChartCanvas } from '../../components/EChartCanvas';
import {
  IconActivity,
  IconBell,
  IconDownload,
  IconGlobe,
  IconHeartPulse,
  IconLayers,
  IconLock,
  IconPackage,
  IconSheet,
  IconSliders,
  IconTerminal,
  IconTransfer,
  IconUsers
} from '../../components/Icons';
import type { AdminTab } from './AdminLayout';
import { AnimatedNumber, DeltaTag, MiniSparkline } from './AdminWidgets';

const DONUT_PALETTE = ['#2563eb', '#059669', '#4f46e5', '#d97706', '#0d9488', '#64748b'];

const AUDIT_SHORT: Record<string, string> = {
  'admin.login': '管理员登录后台',
  'admin.logout': '退出后台登录',
  'admin.credentials.update': '修改管理员密码',
  'analytics.clear': '清理访客统计记录',
  'analytics.visit.delete': '删除单条访客记录',
  'announcement.create': '发布新全局公告',
  'announcement.update': '更新全局公告',
  'announcement.delete': '删除全局公告',
  'release.create': '发布新版安卓包',
  'release.update': '调整版本灰度配置',
  'release.delete': '删除历史版本',
  'relay.settings.update': '更新跨网转发流控',
  'relay.session.disconnect': '强制断开中继会话',
  'cloudcfg.create': '新增机型云控规则',
  'crash.prune': '清理已解决日志'
};

function formatUptime(sec: number): string {
  if (!sec || sec < 60) return `${sec || 0} 秒`;
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '上午好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export function DashboardPanel({
  adminUser = '管理员',
  onJumpTab,
  onOpenTransfer
}: {
  adminUser?: string;
  onJumpTab?: (tab: AdminTab) => void;
  onOpenTransfer?: () => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [announcements, setAnnouncements] = useState<AnnouncementInfo[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogInfo[]>([]);
  const [feedTab, setFeedTab] = useState<'announcements' | 'audit'>('announcements');
  const [samples, setSamples] = useState<RuntimeSampleInfo[]>([]);

  const [relayEnabled, setRelayEnabled] = useState(true);
  const [maxSessions, setMaxSessions] = useState(64);
  const [maxRateMB, setMaxRateMB] = useState(8);
  const [globalMaxRateMB, setGlobalMaxRateMB] = useState(16);
  const [idleSec, setIdleSec] = useState(60);
  const [saving, setSaving] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [savedTip, setSavedTip] = useState('');
  const [error, setError] = useState('');
  const formInitializedRef = useRef(false);
  const relaySwitchId = useId();

  const jump = (tab: AdminTab) => {
    onJumpTab?.(tab);
  };

  const loadLive = (syncForm = false) => {
    api
      .adminDashboard()
      .then((d) => {
        setData(d);
        setError('');
        if (d.runtimeHistory && d.runtimeHistory.length > 0) {
          setSamples(d.runtimeHistory.slice(-48));
        }
        if (syncForm || !formInitializedRef.current) {
          formInitializedRef.current = true;
          setRelayEnabled(d.relay.relayEnabled !== false);
          setMaxSessions(d.relay.maxConcurrentSessions);
          setMaxRateMB(Math.max(1, Math.round(d.relay.maxBytesPerSec / (1024 * 1024))));
          setGlobalMaxRateMB(
            Math.max(1, Math.round((d.relay.globalMaxBytesPerSec ?? 16 * 1024 * 1024) / (1024 * 1024)))
          );
          setIdleSec(d.relay.idleTimeoutSec);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : '读取运行数据失败'));
  };

  const loadWorkbenchData = () => {
    Promise.allSettled([
      api.adminAnalytics(14),
      api.adminListAnnouncements(),
      api.adminListAuditLogs()
    ]).then(([anRes, annRes, logRes]) => {
      if (anRes.status === 'fulfilled') setAnalytics(anRes.value);
      if (annRes.status === 'fulfilled') setAnnouncements(annRes.value.announcements || []);
      if (logRes.status === 'fulfilled') setAuditLogs((logRes.value.logs || []).slice(0, 6));
    });
  };

  useEffect(() => {
    loadLive(true);
    loadWorkbenchData();
    const timer = window.setInterval(() => loadLive(false), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedTip('');
    setError('');
    if (
      !Number.isFinite(maxSessions) ||
      !Number.isFinite(maxRateMB) ||
      !Number.isFinite(globalMaxRateMB) ||
      !Number.isFinite(idleSec)
    ) {
      setError('请填写有效的数字流控参数');
      return;
    }
    setSaving(true);
    try {
      await api.adminUpdateRelaySettings({
        relayEnabled,
        maxConcurrentSessions: Math.min(2048, Math.max(0, Math.round(maxSessions))),
        maxBytesPerSec: Math.min(256, Math.max(1, Math.round(maxRateMB))) * 1024 * 1024,
        globalMaxBytesPerSec: Math.min(512, Math.max(1, Math.round(globalMaxRateMB))) * 1024 * 1024,
        idleTimeoutSec: Math.min(600, Math.max(10, Math.round(idleSec)))
      });
      setSavedTip(
        relayEnabled
          ? '跨网中继流控策略已热更新并立即生效'
          : '已全服关闭跨网中继总闸：服务端现已彻底拒绝中继并断开现有管道，零流量消耗'
      );
      loadLive(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnectRelay = async (sessionId: string) => {
    if (!window.confirm(`确认立即强制断开中继会话 ${sessionId.slice(0, 12)}... 吗？`)) return;
    setDisconnectingId(sessionId);
    setError('');
    setSavedTip('');
    try {
      await api.adminDisconnectRelaySession(sessionId);
      setSavedTip(`已断开中继会话 ${sessionId.slice(0, 12)}...`);
      loadLive(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '断开会话失败');
    } finally {
      setDisconnectingId(null);
    }
  };

  const handleExportWorkbenchExcel = () => {
    const today = new Date().toISOString().slice(0, 10);
    const sum = data?.analytics || analytics?.summary;
    downloadXlsxWorkbook(`流匣工作台运营报表_${today}.xlsx`, [
      {
        name: '今日核心指标',
        title: `流匣工作台 · 运营数据总览（${today} · 本地浏览器生成，零服务器留存）`,
        columns: [
          { header: '指标名称', width: 24 },
          { header: '当前数值', width: 16 },
          { header: '补充说明', width: 42 }
        ],
        rows: [
          ['累计独立访客', sum?.totalUniqueUsers ?? 0, `近七日活跃 ${sum?.weekUniqueUsers ?? 0} 人`],
          ['今日活跃访客', sum?.todayUniqueUsers ?? 0, `昨日 ${sum?.yesterdayUniqueUsers ?? 0} 人 · 今日操作 ${sum?.todayEvents ?? 0} 次`],
          ['安装包累计下载', data?.totalDownloads ?? 0, `今日下载 ${sum?.todayDownloads ?? 0} 次 · 覆盖 ${sum?.provinceCount ?? 0} 个省份`],
          ['当前在线信令设备', data?.signaling.onlinePeers ?? 0, `同网房间 ${data?.signaling.activeLanRooms ?? 0} · 已配对 ${data?.signaling.pairedSessions ?? 0}`],
          ['待处理诊断工单', data?.diagnostics?.openCount ?? 0, `聚合问题组 ${data?.diagnostics?.uniqueGroups ?? 0}`],
          ['用户传输文件服务端落盘', `${data?.relay.storedUserBytes ?? 0} 字节`, '服务端永久零落盘保护']
        ]
      },
      {
        name: '近14日趋势',
        title: `流匣近 14 日访客与下载趋势（${today}）`,
        columns: [
          { header: '日期', width: 16 },
          { header: '独立访客', width: 14 },
          { header: '总操作次数', width: 14 },
          { header: '安装包下载', width: 14 }
        ],
        rows: (analytics?.dailyTrend || []).map((p) => [p.date, p.uniqueVisitors, p.totalEvents, p.downloads])
      },
      {
        name: '热门功能排行',
        title: `流匣核心功能使用分布（${today}）`,
        columns: [
          { header: '排名', width: 10 },
          { header: '功能与页面', width: 28 },
          { header: '累计使用次数', width: 16 }
        ],
        rows: (analytics?.actionStats || []).map((a, i) => [i + 1, a.label, a.count])
      }
    ]);
    setSavedTip('已在浏览器本地导出排版完整的 Excel（.xlsx）运营报表，服务器不留存任何文件');
  };

  const sys = data?.system;
  const relBytes = sys?.diskReleasesBytes ?? 0;
  const resBytes = sys?.diskResourcesBytes ?? 0;
  const dbBytes = sys?.diskDbBytes ?? 0;
  const totalDisk = relBytes + resBytes + dbBytes;
  const openDiag = data?.diagnostics?.openCount ?? data?.crashCount ?? 0;
  const relaySessions = data?.relay.sessions || [];
  const serverRelayEnabled = data?.relay.relayEnabled !== false;
  const sum = data?.analytics || analytics?.summary;

  const dateText = useMemo(
    () =>
      new Date().toLocaleDateString('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long'
      }),
    []
  );

  // Middle Col 1: Smooth 14-day Trend Area Chart (always full real DB data)
  const businessTrendOption = useMemo<EChartsOption>(() => {
    const trend = analytics?.dailyTrend || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15, 23, 42, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        padding: [10, 14],
        textStyle: { color: '#f8fafc', fontSize: 12.5 }
      },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 16,
        textStyle: { color: '#64748b', fontSize: 12 }
      },
      grid: { top: 38, left: 38, right: 16, bottom: 26 },
      xAxis: {
        type: 'category',
        data: trend.map((p) => p.date.slice(5)),
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisTick: { show: false },
        axisLabel: { color: '#64748b', fontSize: 11 }
      },
      yAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: { color: '#94a3b8', fontSize: 11 }
      },
      series: [
        {
          name: '访问与互动',
          type: 'line',
          smooth: 0.3,
          symbolSize: 6,
          lineStyle: { width: 2.4, color: '#2563eb' },
          itemStyle: { color: '#2563eb', borderColor: '#ffffff', borderWidth: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(37, 99, 235, 0.2)' },
                { offset: 1, color: 'rgba(37, 99, 235, 0.01)' }
              ]
            }
          },
          data: trend.map((p) => p.totalEvents)
        },
        {
          name: '独立访客',
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { width: 2.2, color: '#059669' },
          itemStyle: { color: '#059669' },
          data: trend.map((p) => p.uniqueVisitors)
        },
        {
          name: '安装包下载',
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { width: 2, color: '#d97706', type: 'dashed' },
          itemStyle: { color: '#d97706' },
          data: trend.map((p) => p.downloads)
        }
      ]
    };
  }, [analytics]);

  // Middle Col 2: Vibrant Multi-Segment Feature Donut
  const featureSliceList = useMemo(() => (analytics?.actionStats || []).slice(0, 5), [analytics]);
  const featureTotal = useMemo(
    () => featureSliceList.reduce((s, item) => s + item.count, 0),
    [featureSliceList]
  );

  const featureDonutOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(15, 23, 42, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        textStyle: { color: '#f8fafc', fontSize: 12 },
        formatter: '{b}：<strong>{c} 次</strong>（{d}%）'
      },
      title: {
        text: String(featureTotal),
        subtext: '核心互动总计',
        left: 'center',
        top: '38%',
        textStyle: { fontSize: 21, fontWeight: 700, color: '#0f172a' },
        subtextStyle: { fontSize: 11, color: '#94a3b8' },
        itemGap: 4
      },
      color: DONUT_PALETTE,
      series: [
        {
          name: '核心功能占比',
          type: 'pie',
          radius: ['60%', '84%'],
          center: ['50%', '50%'],
          itemStyle: { borderRadius: 5, borderColor: '#ffffff', borderWidth: 2 },
          label: { show: false },
          data: featureSliceList.map((i) => ({ name: i.label, value: i.count }))
        }
      ]
    };
  }, [featureSliceList, featureTotal]);

  // Row 4: Full 30-Minute Server Runtime Waveform (Pre-populated from Go ring buffer!)
  const runtimeWaveOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15, 23, 42, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        padding: [10, 14],
        textStyle: { color: '#f8fafc', fontSize: 12 }
      },
      legend: {
        top: 0,
        left: 'center',
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 18,
        textStyle: { color: '#64748b', fontSize: 12 }
      },
      grid: { top: 46, left: 46, right: 46, bottom: 26 },
      xAxis: {
        type: 'category',
        data: samples.map((s) => s.timeLabel),
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisTick: { show: false },
        axisLabel: { color: '#64748b', fontSize: 10.5 }
      },
      yAxis: [
        {
          type: 'value',
          min: 0,
          name: '堆内存（兆）',
          nameTextStyle: { color: '#64748b', fontSize: 11 },
          splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
          axisLabel: { color: '#64748b', fontSize: 10.5 }
        },
        {
          type: 'value',
          min: 0,
          minInterval: 1,
          name: '协程数',
          nameTextStyle: { color: '#64748b', fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: '#64748b', fontSize: 10.5 }
        }
      ],
      series: [
        {
          name: '堆内存占用',
          type: 'line',
          smooth: 0.3,
          symbolSize: samples.length > 10 ? 0 : 6,
          lineStyle: { width: 2.4, color: '#2563eb' },
          itemStyle: { color: '#2563eb' },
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
          data: samples.map((s) => s.heapMB)
        },
        {
          name: '活跃协程',
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.3,
          symbolSize: samples.length > 10 ? 0 : 5,
          lineStyle: { width: 2, color: '#059669', type: 'dashed' },
          itemStyle: { color: '#059669' },
          data: samples.map((s) => s.goroutines)
        }
      ]
    };
  }, [samples]);

  // 7-day Sparkline rows for Bottom-Right Card
  const spark7 = sum?.sparkline7d || [];
  const sparkRows = useMemo(() => {
    const uvVals = spark7.map((d) => d.uniqueVisitors);
    const evVals = spark7.map((d) => d.totalEvents);
    const dlVals = spark7.map((d) => d.downloads);
    const todayUV = sum?.todayUniqueUsers ?? 0;
    const yestUV = sum?.yesterdayUniqueUsers ?? 0;
    const todayEv = sum?.todayEvents ?? 0;
    const yestEv = sum?.yesterdayEvents ?? 0;
    const todayDl = sum?.todayDownloads ?? 0;
    const yestDl = sum?.yesterdayDownloads ?? 0;
    const maxDayEv = Math.max(0, ...evVals);

    return [
      { label: '今日独立访客', val: `${todayUV} 人`, values: uvVals, cur: todayUV, prev: yestUV, color: '#2563eb' },
      { label: '今日页面与互动', val: `${todayEv} 次`, values: evVals, cur: todayEv, prev: yestEv, color: '#059669' },
      { label: '今日安装包下载', val: `${todayDl} 次`, values: dlVals, cur: todayDl, prev: yestDl, color: '#4f46e5' },
      { label: '近七日单日峰值', val: `${maxDayEv} 次`, values: evVals, cur: sum?.weekUniqueUsers ?? 0, prev: yestUV, color: '#d97706' }
    ];
  }, [spark7, sum]);

  const shortcuts: Array<{
    label: string;
    bg: string;
    fg: string;
    icon: typeof IconGlobe;
    onClick: () => void;
  }> = [
    { label: '访客大屏', bg: '#eff6ff', fg: '#2563eb', icon: IconGlobe, onClick: () => jump('analytics') },
    { label: '版本发布', bg: '#ecfdf5', fg: '#059669', icon: IconPackage, onClick: () => jump('releases') },
    { label: '公告通知', bg: '#fffbeb', fg: '#d97706', icon: IconBell, onClick: () => jump('announcements') },
    { label: '智能日志', bg: '#fef2f2', fg: '#dc2626', icon: IconTerminal, onClick: () => jump('crashes') },
    { label: '按需资源', bg: '#eef2ff', fg: '#4f46e5', icon: IconLayers, onClick: () => jump('resources') },
    { label: '机型云控', bg: '#f0fdfa', fg: '#0d9488', icon: IconSliders, onClick: () => jump('cloud') },
    { label: '系统体检', bg: '#f0fdf4', fg: '#16a34a', icon: IconHeartPulse, onClick: () => jump('checkup') },
    { label: '账号安全', bg: '#f8fafc', fg: '#334155', icon: IconLock, onClick: () => jump('account') },
    { label: '网页互传', bg: '#eff6ff', fg: '#0284c7', icon: IconTransfer, onClick: () => onOpenTransfer?.() }
  ];

  return (
    <div className="admin-stack">
      {/* Clean Enterprise Welcome Banner (Flat White, Pure Chinese, Zero Tech Slop) */}
      <header className="admin-page-hero admin-stagger-1">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconActivity size={20} />
          </span>
          <div>
            <h1 className="admin-hero-title">
              {getGreeting()}，{adminUser}
            </h1>
            <p className="admin-hero-sub">
              {dateText} · 服务已连续运行 {formatUptime(sys?.uptimeSec ?? 0)} · 用户传输文件服务端落盘{' '}
              <strong>{data?.relay.storedUserBytes ?? 0} 字节</strong>
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleExportWorkbenchExcel}>
            <IconSheet size={15} />
            <span>导出运营表格</span>
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => jump('checkup')}>
            <IconHeartPulse size={15} />
            <span>系统体检</span>
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => jump('releases')}>
            <IconPackage size={15} />
            <span>发布新版本</span>
          </button>
        </div>
      </header>

      {savedTip && <div className="notice-banner notice-banner-success">{savedTip}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      {/* Row 1: 4 Clean Enterprise KPI Cards (Soft Icon Squircle + Animated CountUp + Real Day-over-Day Delta) */}
      <div className="admin-kpi-grid admin-stagger-2" role="region" aria-label="核心运营指标">
        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle" data-color="blue">
            <IconUsers size={21} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>累计独立访客</span>
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={sum?.totalUniqueUsers ?? 0} />
            </div>
            <div className="admin-kpi-foot">
              <span className="admin-kpi-sub">近七日 {sum?.weekUniqueUsers ?? 0} 人 · 回访 {sum?.returnVisitorRate ?? 0}%</span>
            </div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle" data-color="green">
            <IconActivity size={21} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>今日活跃访客</span>
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={sum?.todayUniqueUsers ?? 0} />
            </div>
            <div className="admin-kpi-foot">
              <DeltaTag current={sum?.todayUniqueUsers ?? 0} previous={sum?.yesterdayUniqueUsers ?? 0} />
              <span className="admin-kpi-sub">今日互动 {sum?.todayEvents ?? 0} 次</span>
            </div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle" data-color="indigo">
            <IconDownload size={21} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>安装包累计下载</span>
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={data?.totalDownloads ?? 0} />
            </div>
            <div className="admin-kpi-foot">
              <DeltaTag current={sum?.todayDownloads ?? 0} previous={sum?.yesterdayDownloads ?? 0} label="今日" />
              <span className="admin-kpi-sub">覆盖全国 {sum?.provinceCount ?? 0} 省</span>
            </div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle" data-color={openDiag > 0 ? 'red' : 'amber'}>
            <IconTransfer size={21} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>在线设备与待办</span>
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={data?.signaling.onlinePeers ?? 0} suffix=" 台" />
            </div>
            <div className="admin-kpi-foot">
              <span className="admin-kpi-sub">
                中继 {data?.relay.activeSessions ?? 0} 路 · 待处理工单{' '}
                <strong style={{ color: openDiag > 0 ? '#dc2626' : '#059669' }}>{openDiag}</strong>
              </span>
            </div>
          </div>
        </article>
      </div>

      {/* Row 2: 3-Column Full-Width Analytics & Feed (Trend + Feature Donut + Notices/Audit) */}
      <div className="admin-bento-mid admin-stagger-3">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">近 14 日访问与下载趋势</h2>
              <p className="admin-card-sub">按北京时间自然日真实汇总，悬停查看每日转化明细</p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('analytics')}>
              查看地域大屏
            </button>
          </div>
          <EChartCanvas option={businessTrendOption} height={252} ariaLabel="近14日访问与下载趋势图" />
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">核心功能使用占比</h2>
              <p className="admin-card-sub">真实用户访问与功能调用构成</p>
            </div>
            <span className="admin-card-pill">前 {featureSliceList.length} 项</span>
          </div>
          {featureSliceList.length > 0 ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <EChartCanvas option={featureDonutOption} height={154} ariaLabel="核心功能占比环形图" />
              <div className="admin-channel-list">
                {featureSliceList.slice(0, 4).map((item, idx) => {
                  const pct = featureTotal > 0 ? Math.round((item.count / featureTotal) * 1000) / 10 : 0;
                  return (
                    <div key={item.key} className="admin-channel-row" style={{ padding: '7px 10px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minInlineSize: 0 }}>
                        <span style={{ inlineSize: 8, blockSize: 8, borderRadius: '50%', background: DONUT_PALETTE[idx % DONUT_PALETTE.length], flexShrink: 0 }} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 }}>
                          {item.label}
                        </span>
                      </span>
                      <span className="tabular" style={{ fontSize: 12, color: '#64748b', flexShrink: 0 }}>
                        <strong style={{ color: '#0f172a' }}>{pct}%</strong>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="admin-empty-state">暂无功能互动记录</div>
          )}
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">系统公告与动态</h2>
            </div>
            <div className="admin-segmented" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={feedTab === 'announcements'}
                className="admin-segmented-btn"
                style={{ minBlockSize: 26, padding: '0 9px', fontSize: 12 }}
                onClick={() => setFeedTab('announcements')}
              >
                公告
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={feedTab === 'audit'}
                className="admin-segmented-btn"
                style={{ minBlockSize: 26, padding: '0 9px', fontSize: 12 }}
                onClick={() => setFeedTab('audit')}
              >
                操作动态
              </button>
            </div>
          </div>

          {feedTab === 'announcements' ? (
            <div className="admin-feed-list">
              {announcements.slice(0, 5).map((ann) => (
                <button
                  key={ann.id}
                  type="button"
                  className="admin-feed-row"
                  onClick={() => jump('announcements')}
                >
                  <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ann.title}
                    </span>
                    <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                      {formatLocalTime(ann.updatedAt).slice(5, 16)}
                    </span>
                  </div>
                  <span className={`badge ${ann.enabled ? 'badge-success' : ''}`}>
                    {ann.enabled ? '展示中' : '已下线'}
                  </span>
                </button>
              ))}
              {announcements.length === 0 && (
                <div className="admin-empty-state" style={{ padding: '24px 14px' }}>
                  当前未发布全局公告
                  <div style={{ marginBlockStart: 10 }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => jump('announcements')}>
                      立即发布一条公告
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="admin-feed-list">
              {auditLogs.slice(0, 5).map((log) => (
                <button key={log.id} type="button" className="admin-feed-row" onClick={() => jump('crashes')}>
                  <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                    <span style={{ fontSize: 13, fontWeight: 500, color: '#0f172a' }}>
                      {AUDIT_SHORT[log.action] || log.action}
                    </span>
                    <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                      {log.adminUser} · {formatLocalTime(log.createdAt).slice(5, 16)}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: '#64748b' }}>{log.ip}</span>
                </button>
              ))}
              {auditLogs.length === 0 && <div className="admin-empty-state">暂无操作审计记录</div>}
            </div>
          )}
        </section>
      </div>

      {/* Row 3: 3-Column Enterprise Workflow Bento (Todo Checklist + 3x3 Shortcuts + 7-Day Sparkline Overview) */}
      <div className="admin-bento-bottom admin-stagger-4">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">运维待办与状态巡检</h2>
              <p className="admin-card-sub">点击任意项可快速跳转处理</p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('checkup')}>
              深度体检
            </button>
          </div>
          <div className="admin-feed-list">
            <button type="button" className="admin-feed-row" onClick={() => jump('crashes')}>
              <div style={{ display: 'grid', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>客户端诊断工单巡检</span>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  {openDiag > 0 ? `当前有 ${openDiag} 条待处理异常记录` : '所有客户端异常工单已清零'}
                </span>
              </div>
              <span className={`badge ${openDiag > 0 ? 'badge-danger' : 'badge-success'}`}>
                {openDiag > 0 ? `${openDiag} 待处理` : '健康'}
              </span>
            </button>

            <button type="button" className="admin-feed-row" onClick={() => jump('releases')}>
              <div style={{ display: 'grid', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>安装包仓储占用</span>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  安装包 {formatBytes(relBytes)} · 数据库 {formatBytes(dbBytes)} · 总计 {formatBytes(totalDisk)}
                </span>
              </div>
              <span className="badge">管理版本</span>
            </button>

            <button type="button" className="admin-feed-row" onClick={() => jump('announcements')}>
              <div style={{ display: 'grid', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>全局公告推送状态</span>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  生效中公告 {data?.activeAnnouncements ?? 0} 条 · 官网与手机端同步
                </span>
              </div>
              <span className="badge">{data?.activeAnnouncements ?? 0} 条</span>
            </button>

            <button type="button" className="admin-feed-row" onClick={() => jump('checkup')}>
              <div style={{ display: 'grid', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>零落盘与中继保护</span>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  {serverRelayEnabled ? '按需跨网流控开启' : '全服硬阻断模式'} · 用户文件 0 字节
                </span>
              </div>
              <span className="badge badge-success">已保护</span>
            </button>
          </div>
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">快捷功能入口</h2>
              <p className="admin-card-sub">一键直达高频管理与运维模块</p>
            </div>
          </div>
          <div className="admin-shortcut-grid">
            {shortcuts.map((sc) => {
              const Icon = sc.icon;
              return (
                <button key={sc.label} type="button" className="admin-shortcut-tile" onClick={sc.onClick}>
                  <span className="admin-shortcut-icon" style={{ background: sc.bg, color: sc.fg }}>
                    <Icon size={18} />
                  </span>
                  <span>{sc.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">近七日核心指标曲线</h2>
              <p className="admin-card-sub">实时迷你趋势与昨日环比变化</p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('analytics')}>
              更多指标
            </button>
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {sparkRows.map((row) => (
              <div key={row.label} className="admin-spark-row">
                <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                  <span style={{ fontSize: 12, color: '#64748b' }}>{row.label}</span>
                  <strong className="tabular" style={{ fontSize: 15.5, color: '#0f172a' }}>{row.val}</strong>
                </div>
                <MiniSparkline values={row.values} color={row.color} />
                <div style={{ textAlign: 'end', minInlineSize: 78 }}>
                  <DeltaTag current={row.cur} previous={row.prev} label="" />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Row 4: Full 30-Min Server Runtime Waveform + Live Peers / Relay Master Control */}
      <div className="viz-grid-map">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">服务端近 30 分钟实时负载曲线</h2>
              <p className="admin-card-sub">
                后端每 10 秒常驻内存采样（共 {samples.length} 个样本点），打开页面即呈完整连续波形
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className="admin-card-pill">堆内存 {formatBytes(sys?.heapAllocBytes ?? 0)}</span>
              <span className="admin-card-pill admin-card-pill-celadon">协程 {sys?.goroutines ?? 0}</span>
            </div>
          </div>
          <EChartCanvas option={runtimeWaveOption} height={240} ariaLabel="服务端近30分钟内存与协程波形图" />
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">在线信令设备与跨网中继</h2>
              <p className="admin-card-sub">
                在线 {data?.livePeers?.length ?? 0} 台 · 活跃中继 {relaySessions.length} 路 · 实时转发{' '}
                {formatBytes(data?.relay.currentBytesPerSec ?? 0)}/秒
              </p>
            </div>
            <span className="admin-card-pill">累计中继 {formatBytes(data?.relay.totalForwardedBytes ?? 0)}</span>
          </div>

          {relaySessions.length > 0 && (
            <div className="admin-feed-list">
              {relaySessions.map((sess) => (
                <div key={sess.sessionId} className="admin-channel-row">
                  <div style={{ display: 'grid', gap: 2 }}>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{sess.sessionId.slice(0, 16)}...</span>
                    <span style={{ fontSize: 11.5, color: '#64748b' }}>
                      持续 {formatUptime(sess.durationSec)} · 已转发 {formatBytes(sess.forwardedBytes)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={disconnectingId === sess.sessionId}
                    onClick={() => void handleDisconnectRelay(sess.sessionId)}
                  >
                    强断
                  </button>
                </div>
              ))}
            </div>
          )}

          <div tabIndex={0} role="region" aria-label="当前在线设备表" className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>设备名称</th>
                  <th>终端</th>
                  <th>同网分组</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {(data?.livePeers || []).map((peer) => (
                  <tr key={peer.peerId}>
                    <th>{peer.name}</th>
                    <td data-label="终端">
                      {peer.deviceType === 'android' ? '安卓端' : peer.deviceType === 'mobile' ? '手机网页' : '电脑网页'}
                    </td>
                    <td data-label="同网分组" className="mono" style={{ fontSize: 12 }}>
                      分组-{peer.lanRoomTag}
                    </td>
                    <td data-label="状态">
                      <span className={`badge ${peer.paired ? 'badge-success' : ''}`}>
                        {peer.paired ? '已配对' : '待配对'}
                      </span>
                    </td>
                  </tr>
                ))}
                {(data?.livePeers || []).length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', color: '#94a3b8', padding: 20 }}>
                      当前暂无在线信令设备（服务器转发流量消耗为 0）
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Pure-Memory Relay Policy & Bandwidth Guard */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">纯内存流式转发总闸与带宽保护策略</h2>
            <p className="admin-card-sub">
              修改后即时热生效；关闭总闸将直接拒绝一切跨网中继请求，彻底保护云服务器流量包
            </p>
          </div>
          <span className={`admin-card-pill ${serverRelayEnabled ? '' : 'admin-card-pill-celadon'}`}>
            {serverRelayEnabled ? '当前策略：按需允许跨网' : '当前策略：已全服禁流'}
          </span>
        </div>

        <form onSubmit={handleSaveSettings} style={{ display: 'grid', gap: 14 }}>
          <div className="switch-row">
            <label htmlFor={relaySwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>允许跨网加密中继（服务端总闸）</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                {relayEnabled
                  ? '已开启：仅当客户端明确授权临时跨网时才转发密文流，绝不落盘'
                  : '已关闭：全局硬阻断一切中继请求，彻底保护云服务器流量包'}
              </span>
            </label>
            <input
              id={relaySwitchId}
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={relayEnabled}
              onChange={(e) => setRelayEnabled(e.target.checked)}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: 14,
              alignItems: 'end'
            }}
          >
            <div className="field">
              <label htmlFor="cfg-max-sess">最大并发会话数（0~2048）</label>
              <input
                id="cfg-max-sess"
                type="number"
                min={0}
                max={2048}
                className="input"
                value={maxSessions}
                onChange={(e) => setMaxSessions(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="cfg-max-rate">单会话速率上限（兆/秒，最大 256）</label>
              <input
                id="cfg-max-rate"
                type="number"
                min={1}
                max={256}
                className="input"
                value={maxRateMB}
                onChange={(e) => setMaxRateMB(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="cfg-global-rate">全局总带宽上限（兆/秒，最大 512）</label>
              <input
                id="cfg-global-rate"
                type="number"
                min={1}
                max={512}
                className="input"
                value={globalMaxRateMB}
                onChange={(e) => setGlobalMaxRateMB(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="cfg-idle">空闲断连超时（秒）</label>
              <input
                id="cfg-idle"
                type="number"
                min={10}
                max={600}
                className="input"
                value={idleSec}
                onChange={(e) => setIdleSec(Number(e.target.value))}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '保存中...' : '保存并热更新'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
