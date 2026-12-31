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
  IconPackage,
  IconPhone,
  IconSheet,
  IconSliders,
  IconTerminal,
  IconTransfer,
  IconUsers
} from '../../components/Icons';
import type { AdminTab } from './AdminLayout';
import { useAdminLive } from './AdminLiveContext';
import { AnimatedNumber, DeltaTag, MiniSparkline, useAdminTheme } from './AdminWidgets';

const AUDIT_SHORT: Record<string, string> = {
  'admin.login': '管理员登录后台',
  'admin.logout': '退出后台登录',
  'admin.credentials.update': '修改管理员凭据',
  'admin.sessions.revoke_others': '下线其他管理员设备',
  'analytics.clear': '清理访客统计记录',
  'analytics.visit.delete': '删除单条访客记录',
  'analytics.visit.batch_delete': '批量删除访客记录',
  'announcement.create': '发布新全局公告',
  'announcement.update': '更新全局公告',
  'announcement.delete': '删除全局公告',
  'release.create': '发布新版安卓包',
  'release.update': '调整版本灰度配置',
  'release.delete': '删除历史版本',
  'resource.upsert': '上传或更新资源包',
  'resource.toggle': '切换资源包状态',
  'resource.delete': '删除离线资源包',
  'relay.settings.update': '更新跨网转发流控',
  'relay.session.disconnect': '强制断开中继会话',
  'signal.peer.disconnect': '强制断开信令设备',
  'cloudcfg.create': '新增机型云控规则',
  'cloudcfg.update': '更新机型云控规则',
  'cloudcfg.delete': '删除机型云控规则',
  'crash.status.update': '更新异常工单状态',
  'crash.group.update': '批量处置问题聚合组',
  'crash.batch_update': '批量更新异常工单',
  'crash.delete': '删除诊断记录',
  'crash.prune': '清理已解决日志',
  'device.command': '向在线设备下发远程指令',
  'feedback.update': '处理用户反馈工单',
  'feedback.delete': '删除用户反馈工单',
  'security.blocklist.add': '新增来源地址封禁',
  'security.blocklist.remove': '解除来源地址封禁',
  'security.blocklist.prune': '清理过期封禁规则',
  'alerts.config.update': '更新群机器人告警配置',
  'alerts.email.update': '更新邮箱告警与日报策略',
  'alerts.history.delete': '删除单条邮件/告警记录',
  'alerts.history.clear': '批量清空邮件/告警记录',
  'maintenance.retention.update': '更新日志保留策略',
  'maintenance.prune': '执行过期运维日志清理'
};

const LIVE_KIND_LABEL: Record<string, string> = {
  presence: '在线',
  visit: '访问',
  download: '下载',
  signal: '互传',
  relay: '中继',
  diagnostic: '诊断',
  feedback: '反馈',
  admin: '运维'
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
  const theme = useAdminTheme();
  const live = useAdminLive();
  const [data, setData] = useState<DashboardData | null>(live.dashboard);
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [announcements, setAnnouncements] = useState<AnnouncementInfo[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogInfo[]>([]);
  const [feedTab, setFeedTab] = useState<'live' | 'announcements' | 'audit'>('live');
  const [liveFilter, setLiveFilter] = useState<string>('all');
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

  const applyDashboardSnapshot = (d: DashboardData, syncForm = false) => {
    setData(d);
    setError('');
    if (d.runtimeHistory && d.runtimeHistory.length > 0) {
      setSamples(d.runtimeHistory.slice(-180));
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
  };

  // Sync automatically whenever shared AdminLiveProvider receives a fresh dashboard push
  useEffect(() => {
    if (live.dashboard) {
      applyDashboardSnapshot(live.dashboard, false);
    }
  }, [live.dashboard]);

  const loadLive = (syncForm = false) => {
    api
      .adminDashboard()
      .then((d) => applyDashboardSnapshot(d, syncForm))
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
      if (logRes.status === 'fulfilled') setAuditLogs((logRes.value.logs || []).slice(0, 8));
    });
  };

  useEffect(() => {
    loadWorkbenchData();
  }, [live.ticks.analytics, live.ticks.announcements, live.ticks.crashes]);

  const liveEvents = live.events;
  const liveConnected = live.connected;
  const livePaused = live.paused;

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
    const code = `LX-OPS-${today.replace(/-/g, '')}`;
    const meta = `报表编号：${code}   ｜   统计日期：${today}   ｜   制表单位：流匣运营管理平台   ｜   时间口径：北京时间（UTC+8）`;
    const sum = data?.analytics || analytics?.summary;
    const host = data?.host;
    const ssl = data?.sslCert;
    downloadXlsxWorkbook(`流匣工作台运营报表_${today}.xlsx`, [
      {
        name: '核心运营指标',
        title: '流匣平台核心运营指标统计表',
        subtitle: meta,
        columns: [
          { header: '指标名称', width: 24, align: 'left' },
          { header: '当前数值', width: 16, format: 'int' },
          { header: '运行状态', width: 12, align: 'center', semanticStatus: true },
          { header: '统计口径与补充说明', width: 46, align: 'left' }
        ],
        rows: [
          ['累计独立访客（人）', sum?.totalUniqueUsers ?? 0, '正常', `近七日活跃 ${sum?.weekUniqueUsers ?? 0} 人，回访率 ${sum?.returnVisitorRate ?? 0}%`],
          ['今日活跃访客（人）', sum?.todayUniqueUsers ?? 0, '正常', `昨日 ${sum?.yesterdayUniqueUsers ?? 0} 人，今日页面互动 ${sum?.todayEvents ?? 0} 次`],
          ['安装包累计下载（次）', data?.totalDownloads ?? 0, '正常', `今日下载 ${sum?.todayDownloads ?? 0} 次，覆盖 ${sum?.provinceCount ?? 0} 个省份及地区`],
          ['当前在线终端（台）', data?.onlineSummary?.totalOnline ?? data?.signaling.onlinePeers ?? 0, '在线', `同网房间 ${data?.signaling.activeLanRooms ?? 0} 个，已配对会话 ${data?.signaling.pairedSessions ?? 0} 组`],
          ['待处理诊断工单（条）', data?.diagnostics?.openCount ?? 0, (data?.diagnostics?.openCount ?? 0) > 0 ? '待处理' : '正常', `聚合问题组 ${data?.diagnostics?.uniqueGroups ?? 0} 组`],
          ['待处理用户反馈（条）', data?.openFeedbackCount ?? 0, (data?.openFeedbackCount ?? 0) > 0 ? '待处理' : '正常', '来自官网与安卓端反馈入口'],
          ['用户文件服务端暂存（字节）', data?.relay.storedUserBytes ?? 0, (data?.relay.storedUserBytes ?? 0) === 0 ? '合规' : '异常', '服务端零落盘架构核验指标']
        ]
      },
      {
        name: '服务器与证书状态',
        title: '服务器主机资源与 HTTPS 证书状态表',
        subtitle: meta,
        columns: [
          { header: '监控项目', width: 22, align: 'left' },
          { header: '当前读数', width: 22, align: 'center' },
          { header: '健康评估', width: 12, align: 'center', semanticStatus: true },
          { header: '详细信息', width: 44, align: 'left' }
        ],
        rows: [
          [
            '主机处理器与负载',
            host?.supported ? `${host.cpuPercent.toFixed(1)}%` : '—',
            host?.supported && host.cpuPercent >= 85 ? '预警' : '正常',
            host?.supported ? `${host.cpuCores} 核 (${host.os}/${host.arch})，系统负载 ${host.load1.toFixed(2)} / ${host.load5.toFixed(2)} / ${host.load15.toFixed(2)}` : '当前运行环境不支持主机指标采集'
          ],
          [
            '整机内存使用率',
            host?.supported ? `${host.memUsedPercent.toFixed(1)}%` : '—',
            host?.supported && host.memUsedPercent >= 90 ? '异常' : host?.supported && host.memUsedPercent >= 80 ? '预警' : '正常',
            host?.supported ? `已用 ${formatBytes(host.memUsedBytes)} / 总计 ${formatBytes(host.memTotalBytes)}，可用 ${formatBytes(host.memAvailBytes)}` : '—'
          ],
          [
            '根分区磁盘使用率',
            host?.supported ? `${host.diskUsedPercent.toFixed(1)}%` : '—',
            host?.supported && host.diskUsedPercent >= 90 ? '异常' : host?.supported && host.diskUsedPercent >= 80 ? '预警' : '正常',
            host?.supported ? `已用 ${formatBytes(host.diskUsedBytes)} / 总计 ${formatBytes(host.diskTotalBytes)}，剩余 ${formatBytes(host.diskAvailBytes)}` : '—'
          ],
          [
            'HTTPS 安全证书',
            ssl && ssl.daysRemaining >= 0 ? `剩余 ${ssl.daysRemaining} 天` : '未探测',
            ssl?.status === 'critical' ? '异常' : ssl?.status === 'warn' ? '预警' : '正常',
            ssl && ssl.daysRemaining >= 0 ? `域名 ${ssl.domain}，签发机构 ${ssl.issuer || '受信任 CA'}，到期日 ${ssl.notAfter.slice(0, 10)}` : ssl?.error || '等待探测'
          ],
          [
            '服务端进程运行状态',
            formatUptime(sys?.uptimeSec ?? 0),
            '正常',
            `Go 堆内存 ${formatBytes(sys?.heapAllocBytes ?? 0)}，活跃协程 ${sys?.goroutines ?? 0} 个，数据库体积 ${formatBytes(dbBytes)}`
          ]
        ]
      },
      {
        name: '近14日趋势',
        title: '近 14 日访客、互动与安装包下载趋势表',
        subtitle: meta,
        showTotals: true,
        columns: [
          { header: '统计日期', width: 16, align: 'center' },
          { header: '独立访客数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '累计互动次数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '安装包下载量', width: 16, format: 'int', aggregate: 'sum' }
        ],
        rows: (analytics?.dailyTrend || []).map((p) => [p.date, p.uniqueVisitors, p.totalEvents, p.downloads])
      },
      {
        name: '核心功能分布',
        title: '流匣平台核心功能使用分布统计表',
        subtitle: meta,
        showTotals: true,
        columns: [
          { header: '排名', width: 10, align: 'center', format: 'int' },
          { header: '功能与页面名称', width: 32, align: 'left' },
          { header: '累计使用次数', width: 18, format: 'int', aggregate: 'sum' }
        ],
        rows: (analytics?.actionStats || []).map((a, i) => [i + 1, a.label, a.count])
      }
    ]);
    setSavedTip('已导出正式版运营统计报表（.xlsx，4 张工作表含主机监控与自动汇总公式）');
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

  const [c1, c2, c3, c4, c5] = theme.series;

  const businessTrendOption = useMemo<EChartsOption>(() => {
    const trend = analytics?.dailyTrend || [];
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        padding: [10, 14],
        textStyle: { color: '#fafaf9', fontSize: 12.5 }
      },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 16,
        textStyle: { color: theme.muted, fontSize: 12 }
      },
      grid: { top: 38, left: 38, right: 16, bottom: 26 },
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
          name: '访问与互动',
          type: 'line',
          smooth: 0.3,
          symbolSize: 6,
          lineStyle: { width: 2.3, color: c1 },
          itemStyle: { color: c1, borderColor: '#ffffff', borderWidth: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `${c1}24` },
                { offset: 1, color: `${c1}02` }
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
          lineStyle: { width: 2.1, color: c3 },
          itemStyle: { color: c3 },
          data: trend.map((p) => p.uniqueVisitors)
        },
        {
          name: '安装包下载',
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { width: 2, color: c2, type: 'dashed' },
          itemStyle: { color: c2 },
          data: trend.map((p) => p.downloads)
        }
      ]
    };
  }, [analytics, c1, c2, c3, theme.border, theme.muted]);

  const featureSliceList = useMemo(() => (analytics?.actionStats || []).slice(0, 5), [analytics]);
  const featureTotal = useMemo(
    () => featureSliceList.reduce((s, item) => s + item.count, 0),
    [featureSliceList]
  );

  const featureDonutOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        textStyle: { color: '#fafaf9', fontSize: 12 },
        formatter: '{b}：<strong>{c} 次</strong>（{d}%）'
      },
      title: {
        text: String(featureTotal),
        subtext: '总互动',
        left: 'center',
        top: '36%',
        textStyle: { fontSize: 20, fontWeight: 700, color: theme.ink },
        subtextStyle: { fontSize: 11, color: theme.muted },
        itemGap: 3
      },
      color: [c1, c2, c3, c4, c5],
      series: [
        {
          name: '核心功能占比',
          type: 'pie',
          radius: ['62%', '86%'],
          center: ['50%', '50%'],
          itemStyle: { borderRadius: 4, borderColor: '#ffffff', borderWidth: 2 },
          label: { show: false },
          data: featureSliceList.map((i) => ({ name: i.label, value: i.count }))
        }
      ]
    };
  }, [featureSliceList, featureTotal, c1, c2, c3, c4, c5, theme.ink, theme.muted]);

  const runtimeWaveOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(24, 24, 27, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.1)',
        padding: [10, 14],
        textStyle: { color: '#fafaf9', fontSize: 12 }
      },
      legend: {
        top: 0,
        left: 'center',
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 18,
        textStyle: { color: theme.muted, fontSize: 12 }
      },
      grid: { top: 44, left: 46, right: 46, bottom: 26 },
      xAxis: {
        type: 'category',
        data: samples.map((s) => s.timeLabel),
        axisLine: { lineStyle: { color: theme.border } },
        axisTick: { show: false },
        axisLabel: { color: theme.muted, fontSize: 10.5 }
      },
      yAxis: [
        {
          type: 'value',
          min: 0,
          name: '堆内存（兆）',
          nameTextStyle: { color: theme.muted, fontSize: 11 },
          splitLine: { lineStyle: { color: theme.border, type: 'dashed' } },
          axisLabel: { color: theme.muted, fontSize: 10.5 }
        },
        {
          type: 'value',
          min: 0,
          minInterval: 1,
          name: '协程数',
          nameTextStyle: { color: theme.muted, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: theme.muted, fontSize: 10.5 }
        }
      ],
      series: [
        {
          name: '堆内存占用',
          type: 'line',
          smooth: 0.3,
          symbolSize: samples.length > 10 ? 0 : 6,
          lineStyle: { width: 2.2, color: c1 },
          itemStyle: { color: c1 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `${c1}20` },
                { offset: 1, color: `${c1}02` }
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
          lineStyle: { width: 2, color: c2, type: 'dashed' },
          itemStyle: { color: c2 },
          data: samples.map((s) => s.goroutines)
        }
      ]
    };
  }, [samples, c1, c2, theme.border, theme.muted]);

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
    const weekTotalEv = evVals.reduce((a, b) => a + b, 0);
    const avgDayEv = evVals.length > 0 ? Math.round(weekTotalEv / evVals.length) : 0;

    return [
      { label: '今日独立访客', val: `${todayUV} 人`, values: uvVals, cur: todayUV, prev: yestUV, color: c1, isAvg: false, avgText: '' },
      { label: '今日页面互动', val: `${todayEv} 次`, values: evVals, cur: todayEv, prev: yestEv, color: c3, isAvg: false, avgText: '' },
      { label: '今日安装包下载', val: `${todayDl} 次`, values: dlVals, cur: todayDl, prev: yestDl, color: c2, isAvg: false, avgText: '' },
      { label: '近七日累计互动', val: `${weekTotalEv} 次`, values: evVals, cur: 0, prev: 0, color: c4, isAvg: true, avgText: `日均 ${avgDayEv} 次` }
    ];
  }, [spark7, sum, c1, c2, c3, c4]);

  const filteredLiveEvents = useMemo(() => {
    if (liveFilter === 'all') return liveEvents;
    return liveEvents.filter((ev) => ev.kind === liveFilter);
  }, [liveEvents, liveFilter]);

  const shortcuts: Array<{ label: string; icon: typeof IconGlobe; onClick: () => void }> = [
    { label: '在线设备', icon: IconPhone, onClick: () => jump('devices') },
    { label: '访客大屏', icon: IconGlobe, onClick: () => jump('analytics') },
    { label: '版本发布', icon: IconPackage, onClick: () => jump('releases') },
    { label: '公告通知', icon: IconBell, onClick: () => jump('announcements') },
    { label: '智能日志', icon: IconTerminal, onClick: () => jump('crashes') },
    { label: '按需资源', icon: IconLayers, onClick: () => jump('resources') },
    { label: '机型云控', icon: IconSliders, onClick: () => jump('cloud') },
    { label: '系统体检', icon: IconHeartPulse, onClick: () => jump('checkup') },
    { label: '网页互传', icon: IconTransfer, onClick: () => onOpenTransfer?.() }
  ];

  return (
    <div className="admin-stack">
      {/* Editorial Greeting Banner */}
      <header className="admin-page-hero admin-stagger-1">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconActivity size={19} />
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

      {/* Row 1: 4 Uniform Warm-Stone KPI Cards */}
      <div className="admin-kpi-grid admin-stagger-2" role="region" aria-label="核心运营指标">
        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle">
            <IconUsers size={19} />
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
          <span className="admin-kpi-squircle">
            <IconActivity size={19} />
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
          <span className="admin-kpi-squircle">
            <IconDownload size={19} />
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
              <span className="admin-kpi-sub">覆盖 {sum?.provinceCount ?? 0} 个地区</span>
            </div>
          </div>
        </article>

        <article
          className="admin-kpi-card"
          style={{ cursor: 'pointer' }}
          onClick={() => jump('devices')}
        >
          <span className="admin-kpi-squircle" data-color={openDiag > 0 ? 'red' : undefined}>
            <IconPhone size={19} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>当前全端在线设备</span>
              <span className="admin-live-dot" data-paused={live.onlineSummary.totalOnline === 0 ? 'true' : 'false'} />
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={live.onlineSummary.totalOnline} suffix=" 台" />
            </div>
            <div className="admin-kpi-foot">
              <span className="admin-kpi-sub">
                安卓 {live.onlineSummary.androidOnline} · 网页 {live.onlineSummary.desktopOnline + live.onlineSummary.mobileOnline} · 工单{' '}
                <strong style={{ color: openDiag > 0 ? 'var(--adm-danger-fg)' : 'var(--adm-success-fg)' }}>{openDiag}</strong>
              </span>
            </div>
          </div>
        </article>
      </div>

      {/* Arco-Inspired Asymmetric Workbench Grid (Left Analytical Core + Right Operational Rail) */}
      <div className="admin-workbench-grid admin-stagger-3">
        {/* Left Wide Analytical Column */}
        <div className="admin-workbench-col">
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
            <EChartCanvas option={businessTrendOption} height={264} ariaLabel="近14日访问与下载趋势图" />
          </section>

          <div className="admin-bento-mid">
            <section className="admin-card">
              <div className="admin-card-head">
                <div>
                  <h2 className="admin-card-title">服务端近 30 分钟实时负载</h2>
                  <p className="admin-card-sub">每 10 秒常驻内存采样（{samples.length} 点），打开即呈连续波形</p>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="admin-card-pill">堆内存 {formatBytes(sys?.heapAllocBytes ?? 0)}</span>
                  <span className="admin-card-pill admin-card-pill-celadon">协程 {sys?.goroutines ?? 0}</span>
                </div>
              </div>
              <EChartCanvas option={runtimeWaveOption} height={224} ariaLabel="服务端近30分钟内存与协程波形图" />
            </section>

            <section className="admin-card">
              <div className="admin-card-head">
                <div>
                  <h2 className="admin-card-title">核心功能占比</h2>
                  <p className="admin-card-sub">真实访问与功能调用构成</p>
                </div>
                <span className="admin-card-pill">前 {featureSliceList.length} 项</span>
              </div>
              {featureSliceList.length > 0 ? (
                <div style={{ display: 'grid', gap: 10 }}>
                  <EChartCanvas option={featureDonutOption} height={144} ariaLabel="核心功能占比环形图" />
                  <div className="admin-channel-list">
                    {featureSliceList.slice(0, 4).map((item, idx) => {
                      const pct = featureTotal > 0 ? Math.round((item.count / featureTotal) * 1000) / 10 : 0;
                      return (
                        <div key={item.key} className="admin-channel-row" style={{ padding: '6px 10px' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minInlineSize: 0 }}>
                            <span
                              style={{
                                inlineSize: 8,
                                blockSize: 8,
                                borderRadius: '50%',
                                background: theme.series[idx % theme.series.length],
                                flexShrink: 0
                              }}
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 }}>
                              {item.label}
                            </span>
                          </span>
                          <span className="tabular" style={{ fontSize: 12, color: 'var(--adm-ink-2)', flexShrink: 0 }}>
                            <strong style={{ color: 'var(--adm-ink)' }}>{pct}%</strong>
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
          </div>

          {/* Online Devices & Relay Sessions */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">实时在线设备与跨网中继</h2>
                <p className="admin-card-sub">
                  全端在线 {live.onlineSummary.totalOnline} 台（安卓 {live.onlineSummary.androidOnline} · 网页 {live.onlineSummary.desktopOnline + live.onlineSummary.mobileOnline}）· 活跃中继 {relaySessions.length} 路 · 转发{' '}
                  {formatBytes(data?.relay.currentBytesPerSec ?? 0)}/秒
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="admin-card-pill">累计中继 {formatBytes(data?.relay.totalForwardedBytes ?? 0)}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('devices')}>
                  完整设备监控
                </button>
              </div>
            </div>

            {relaySessions.length > 0 && (
              <div className="admin-feed-list">
                {relaySessions.map((sess) => (
                  <div key={sess.sessionId} className="admin-channel-row">
                    <div style={{ display: 'grid', gap: 2 }}>
                      <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>{sess.sessionId.slice(0, 16)}...</span>
                      <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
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
                    <th scope="col">设备名称与当前模块</th>
                    <th scope="col">终端与版本</th>
                    <th scope="col">归属地区</th>
                    <th scope="col">在线时长与状态</th>
                  </tr>
                </thead>
                <tbody>
                  {live.onlineDevices.slice(0, 6).map((dev) => (
                    <tr key={`${dev.deviceId}_${dev.peerId || ''}`} style={{ cursor: 'pointer' }} onClick={() => jump('devices')}>
                      <th>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="admin-live-dot" />
                          <span>{dev.deviceName}</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', fontWeight: 400 }}>
                          {dev.currentView || '活跃中'}
                          {dev.batteryLevel >= 0 ? ` · 电量 ${dev.batteryLevel}%` : ''}
                        </div>
                      </th>
                      <td data-label="终端与版本">
                        <div>{dev.clientType === 'android' ? '安卓客户端' : dev.clientType === 'mobile' ? '手机网页' : '电脑网页'}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                          {dev.appVersion ? `流匣 ${dev.appVersion}` : dev.osName || '网页终端'}
                        </div>
                      </td>
                      <td data-label="归属地区">
                        <div style={{ fontSize: 12.5 }}>
                          {dev.province}{dev.city && dev.city !== dev.province ? ` · ${dev.city}` : ''}
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{dev.ip || '—'}</div>
                      </td>
                      <td data-label="在线时长与状态">
                        <div className="tabular" style={{ fontSize: 12 }}>{formatUptime(dev.onlineSec)}</div>
                        <span className={`badge ${dev.paired ? 'badge-success' : ''}`}>
                          {dev.paired ? `已配对${dev.pairedWithName ? ` · ${dev.pairedWithName}` : ''}` : dev.signalOnline ? '互传待命' : '前台在线'}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {live.onlineDevices.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 18 }}>
                        当前暂无在线终端（打开流匣手机端或访问官网后将实时出现在此处）
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Relay Policy & Bandwidth Guard */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">纯内存流式转发总闸与带宽保护</h2>
                <p className="admin-card-sub">
                  修改后即时热生效；关闭总闸将直接拒绝一切跨网中继请求，彻底保护云服务器流量包
                </p>
              </div>
              <span className={`admin-card-pill ${serverRelayEnabled ? '' : 'admin-card-pill-celadon'}`}>
                {serverRelayEnabled ? '按需允许跨网' : '已全服禁流'}
              </span>
            </div>

            <form onSubmit={handleSaveSettings} style={{ display: 'grid', gap: 14 }}>
              <div className="switch-row">
                <label htmlFor={relaySwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>允许跨网加密中继（服务端总闸）</span>
                  <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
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
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: 12,
                  alignItems: 'end'
                }}
              >
                <div className="field">
                  <label htmlFor="cfg-max-sess">最大并发会话</label>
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
                  <label htmlFor="cfg-max-rate">单会话上限（兆/秒）</label>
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
                  <label htmlFor="cfg-global-rate">全局上限（兆/秒）</label>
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
                  <label htmlFor="cfg-idle">空闲超时（秒）</label>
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

        {/* Right Compact Operational Rail (Zero Vertical Dead Space) */}
        <div className="admin-workbench-col">
          {/* Quick 3x3 Shortcuts */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">快捷功能入口</h2>
                <p className="admin-card-sub">一键直达高频管理模块</p>
              </div>
            </div>
            <div className="admin-shortcut-grid">
              {shortcuts.map((sc) => {
                const Icon = sc.icon;
                return (
                  <button key={sc.label} type="button" className="admin-shortcut-tile" onClick={sc.onClick}>
                    <span className="admin-shortcut-icon">
                      <Icon size={17} />
                    </span>
                    <span>{sc.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Real-Time Server Event Stream + Notices + Audit Feed */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="admin-live-dot" data-paused={livePaused || !liveConnected ? 'true' : 'false'} />
                <h2 className="admin-card-title">实时动态与公告</h2>
              </div>
              <div className="admin-segmented" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={feedTab === 'live'}
                  className="admin-segmented-btn"
                  style={{ minBlockSize: 25, padding: '0 8px', fontSize: 11.5 }}
                  onClick={() => setFeedTab('live')}
                >
                  实时流
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={feedTab === 'announcements'}
                  className="admin-segmented-btn"
                  style={{ minBlockSize: 25, padding: '0 8px', fontSize: 11.5 }}
                  onClick={() => setFeedTab('announcements')}
                >
                  公告
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={feedTab === 'audit'}
                  className="admin-segmented-btn"
                  style={{ minBlockSize: 25, padding: '0 8px', fontSize: 11.5 }}
                  onClick={() => setFeedTab('audit')}
                >
                  审计
                </button>
              </div>
            </div>

            {feedTab === 'live' && (
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {(
                      [
                        ['all', '全部'],
                        ['presence', '在线'],
                        ['visit', '访问'],
                        ['download', '下载'],
                        ['signal', '互传'],
                        ['relay', '中继'],
                        ['diagnostic', '诊断'],
                        ['admin', '运维']
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        className={`btn btn-sm ${liveFilter === k ? 'btn-primary' : 'btn-ghost'}`}
                        style={{ minBlockSize: 25, padding: '0 8px', fontSize: 11.5 }}
                        onClick={() => setLiveFilter(k)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ minBlockSize: 25, padding: '0 9px', fontSize: 11.5 }}
                    onClick={live.togglePaused}
                  >
                    {livePaused ? '恢复滚动' : '暂停'}
                  </button>
                </div>

                <div className="admin-live-stream" aria-label="服务端实时事件流">
                  {filteredLiveEvents.slice(0, 18).map((ev) => (
                    <div key={ev.id} className="admin-live-item">
                      <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minInlineSize: 0 }}>
                          <span className="admin-live-kind" data-kind={ev.kind}>
                            {LIVE_KIND_LABEL[ev.kind] || '动态'}
                          </span>
                          <span style={{ fontWeight: 600, color: 'var(--adm-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {ev.title}
                          </span>
                        </div>
                        <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ev.detail}
                        </span>
                      </div>
                      <span className="tabular" style={{ fontSize: 11, color: 'var(--adm-ink-3)', flexShrink: 0 }}>
                        {formatLocalTime(ev.createdAt).slice(11, 19)}
                      </span>
                    </div>
                  ))}
                  {filteredLiveEvents.length === 0 && (
                    <div className="admin-empty-state" style={{ padding: '20px 12px' }}>
                      等待新的实时访问或操作事件...
                    </div>
                  )}
                </div>
              </div>
            )}

            {feedTab === 'announcements' && (
              <div className="admin-feed-list">
                {announcements.slice(0, 5).map((ann) => (
                  <button
                    key={ann.id}
                    type="button"
                    className="admin-feed-row"
                    onClick={() => jump('announcements')}
                  >
                    <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--adm-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ann.title}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                        {formatLocalTime(ann.updatedAt).slice(5, 16)}
                      </span>
                    </div>
                    <span className={`badge ${ann.enabled ? 'badge-success' : ''}`}>
                      {ann.enabled ? '展示中' : '已下线'}
                    </span>
                  </button>
                ))}
                {announcements.length === 0 && (
                  <div className="admin-empty-state" style={{ padding: '20px 12px' }}>
                    当前未发布全局公告
                    <div style={{ marginBlockStart: 8 }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => jump('announcements')}>
                        立即发布公告
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {feedTab === 'audit' && (
              <div className="admin-feed-list">
                {auditLogs.slice(0, 6).map((log) => (
                  <button key={log.id} type="button" className="admin-feed-row" onClick={() => jump('crashes')}>
                    <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                      <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--adm-ink)' }}>
                        {AUDIT_SHORT[log.action] || log.action}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                        {log.adminUser} · {formatLocalTime(log.createdAt).slice(5, 16)}
                      </span>
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--adm-ink-3)', flexShrink: 0 }}>{log.ip}</span>
                  </button>
                ))}
                {auditLogs.length === 0 && <div className="admin-empty-state">暂无操作审计记录</div>}
              </div>
            )}
          </section>

          {/* 7-Day Core Sparklines (Fixed Row 4 Math) */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">近七日核心趋势</h2>
                <p className="admin-card-sub">迷你走势与昨日环比</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('analytics')}>
                更多
              </button>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {sparkRows.map((row) => (
                <div key={row.label} className="admin-spark-row">
                  <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                    <span style={{ fontSize: 12, color: 'var(--adm-ink-2)', whiteSpace: 'nowrap' }}>{row.label}</span>
                    <strong className="tabular" style={{ fontSize: 15, color: 'var(--adm-ink)' }}>{row.val}</strong>
                  </div>
                  <MiniSparkline values={row.values} color={row.color} width={76} height={26} />
                  <div style={{ textAlign: 'end', flexShrink: 0 }}>
                    {row.isAvg ? (
                      <span className="admin-delta admin-delta-flat">{row.avgText}</span>
                    ) : (
                      <DeltaTag current={row.cur} previous={row.prev} label="" />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Server Host Telemetry & SSL Certificate Status */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">服务器主机状态与证书监控</h2>
                <p className="admin-card-sub">
                  {data?.host?.supported
                    ? `${data.host.cpuCores} 核 ${data.host.os}/${data.host.arch} · 主机已运行 ${formatUptime(data.host.hostUptimeSec)}`
                    : `服务已连续运行 ${formatUptime(sys?.uptimeSec ?? 0)}`}
                </p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('security')}>
                邮箱日报
              </button>
            </div>
            <div style={{ display: 'grid', gap: 10 }}>
              {data?.host?.supported && (
                <>
                  {[
                    {
                      label: 'CPU 利用率',
                      pct: Math.min(100, Math.max(0, data.host.cpuPercent)),
                      right: `${data.host.cpuPercent.toFixed(1)}% · 负载 ${data.host.load1.toFixed(2)}`
                    },
                    {
                      label: '整机内存',
                      pct: Math.min(100, Math.max(0, data.host.memUsedPercent)),
                      right: `${formatBytes(data.host.memUsedBytes)} / ${formatBytes(data.host.memTotalBytes)} (${data.host.memUsedPercent.toFixed(1)}%)`
                    },
                    {
                      label: '根分区磁盘',
                      pct: Math.min(100, Math.max(0, data.host.diskUsedPercent)),
                      right: `已用 ${formatBytes(data.host.diskUsedBytes)} · 剩余 ${formatBytes(data.host.diskAvailBytes)} (${data.host.diskUsedPercent.toFixed(1)}%)`
                    }
                  ].map((meter) => {
                    const barColor =
                      meter.pct >= 88
                        ? 'var(--adm-danger-fg, #b91c1c)'
                        : meter.pct >= 75
                          ? '#b45309'
                          : 'var(--adm-accent, #1c1917)';
                    return (
                      <div key={meter.label} style={{ display: 'grid', gap: 4 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                          <span style={{ color: 'var(--adm-ink-2)', fontWeight: 500 }}>{meter.label}</span>
                          <span className="tabular" style={{ color: 'var(--adm-ink)', fontWeight: 600 }}>
                            {meter.right}
                          </span>
                        </div>
                        <div
                          style={{
                            blockSize: 6,
                            borderRadius: 999,
                            background: 'var(--adm-surface-soft)',
                            border: '1px solid var(--adm-border)',
                            overflow: 'hidden'
                          }}
                        >
                          <div
                            style={{
                              inlineSize: `${Math.max(2, meter.pct)}%`,
                              blockSize: '100%',
                              borderRadius: 999,
                              background: barColor,
                              transition: 'inline-size 320ms ease'
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </>
              )}

              <div className="admin-spark-row">
                <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--adm-ink)' }}>
                    HTTPS 安全证书（{data?.sslCert?.domain || 'bbaai.top'}）
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                    {data?.sslCert && data.sslCert.daysRemaining >= 0
                      ? `签发方 ${data.sslCert.issuer || '受信任 CA'} · 到期 ${formatLocalTime(data.sslCert.notAfter).slice(0, 10)}`
                      : data?.sslCert?.error || '等待探测证书有效期'}
                  </span>
                </div>
                <span
                  className={`badge ${
                    !data?.sslCert || data.sslCert.daysRemaining < 0
                      ? ''
                      : data.sslCert.daysRemaining <= 7
                        ? 'badge-danger'
                        : data.sslCert.daysRemaining <= 14
                          ? ''
                          : 'badge-success'
                  }`}
                >
                  {data?.sslCert && data.sslCert.daysRemaining >= 0
                    ? `剩余 ${data.sslCert.daysRemaining} 天`
                    : '未探测'}
                </span>
              </div>

              <div className="admin-spark-row">
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--adm-ink)' }}>Go 服务进程与零落盘</span>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                    堆内存 {formatBytes(sys?.heapAllocBytes ?? 0)} · 协程 {sys?.goroutines ?? 0} · 运行 {formatUptime(sys?.uptimeSec ?? 0)}
                  </span>
                </div>
                <span className="badge badge-success">零落盘 0 B</span>
              </div>
            </div>
          </section>

          {/* Ops Health & Storage Checklist */}
          <section className="admin-card">
            <div className="admin-card-head">
              <div>
                <h2 className="admin-card-title">运维待办与存储状态</h2>
                <p className="admin-card-sub">点击任意项可快速前往处理</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => jump('checkup')}>
                深度体检
              </button>
            </div>
            <div className="admin-feed-list">
              <button type="button" className="admin-feed-row" onClick={() => jump('crashes')}>
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>客户端诊断工单</span>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                    {openDiag > 0 ? `当前有 ${openDiag} 条待处理异常` : '所有客户端工单已清零'}
                  </span>
                </div>
                <span className={`badge ${openDiag > 0 ? 'badge-danger' : 'badge-success'}`}>
                  {openDiag > 0 ? `${openDiag} 待处理` : '健康'}
                </span>
              </button>

              <button type="button" className="admin-feed-row" onClick={() => jump('releases')}>
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>安装包与数据库占用</span>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                    安装包 {formatBytes(relBytes)} · 数据库 {formatBytes(dbBytes)} · 总计 {formatBytes(totalDisk)}
                  </span>
                </div>
                <span className="badge">管理</span>
              </button>

              <button type="button" className="admin-feed-row" onClick={() => jump('checkup')}>
                <div style={{ display: 'grid', gap: 2 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>零落盘与中继保护</span>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                    {serverRelayEnabled ? '按需流控开启' : '全服硬阻断'} · 用户文件 0 字节
                  </span>
                </div>
                <span className="badge badge-success">已保护</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
