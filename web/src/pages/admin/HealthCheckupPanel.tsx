import { useEffect, useMemo, useState } from 'react';
import {
  api,
  formatLocalTime,
  type AnalyticsOverview,
  type DashboardData,
  type HealthCheckupInfo,
  type ReleaseInfo
} from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { copyTextReliable } from '../../protocol/clipboard';
import { IconCopy, IconHeartPulse, IconRefresh, IconSheet } from '../../components/Icons';
import type { AdminTab } from './AdminLayout';
import { useAdminLive } from './AdminLiveContext';

const STATUS_META: Record<string, { label: string; cls: string }> = {
  ok: { label: '状态良好', cls: 'badge-success' },
  warn: { label: '建议关注', cls: 'badge-warning' },
  error: { label: '需要处理', cls: 'badge-danger' }
};

export function HealthCheckupPanel({ onJumpTab }: { onJumpTab: (tab: AdminTab) => void }) {
  const live = useAdminLive();
  const [checkup, setCheckup] = useState<HealthCheckupInfo | null>(null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [releases, setReleases] = useState<ReleaseInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const runCheckup = (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError('');
      setNotice('');
    }
    Promise.all([
      api.adminHealthCheckup(),
      api.adminDashboard(),
      api.adminAnalytics(14),
      api.adminListReleases()
    ])
      .then(([chk, dash, an, rels]) => {
        setCheckup(chk);
        setDashboard(dash);
        setAnalytics(an);
        setReleases(rels.releases || []);
        setError('');
      })
      .catch((err) => {
        if (!silent) setError(err instanceof Error ? err.message : '执行系统体检失败');
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    runCheckup(false);
  }, []);

  useEffect(() => {
    if (live.ticks.all === 0) return;
    runCheckup(true);
  }, [live.ticks.all]);

  const score = checkup?.score ?? null;
  const ringColor =
    score === null ? '#d4d1c7' : score >= 90 ? '#2d6a4f' : score >= 70 ? '#9a6523' : '#b91c1c';

  const dailyReportText = useMemo(() => {
    const todayStr = new Date().toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long'
    });
    const sum = analytics?.summary;
    const topProv = analytics?.provinceStats?.[0];
    const topAct = analytics?.actionStats?.[0];
    const lines = [
      `【流匣系统运营与体检简报】`,
      `生成日期：${todayStr}`,
      `系统健康评分：${score ?? '巡检中'} 分（用户传输文件服务端落盘：${checkup?.storedUserBytes ?? 0} 字节）`,
      ``,
      `一、核心访问与转化`,
      `- 累计独立访客：${sum?.totalUniqueUsers ?? 0} 人（今日活跃 ${sum?.todayUniqueUsers ?? 0} 人，近七日 ${sum?.weekUniqueUsers ?? 0} 人）`,
      `- 累计功能与页面互动：${sum?.totalEvents ?? 0} 次（今日 ${sum?.todayEvents ?? 0} 次，平均停留 ${sum?.avgDwellSec ?? 0} 秒）`,
      `- 安卓安装包累计下载：${dashboard?.totalDownloads ?? 0} 次（覆盖 ${sum?.provinceCount ?? 0} 个省份与地区）`,
      topProv ? `- 最活跃地域：${topProv.province}（${topProv.uniqueVisitors} 人，占比 ${topProv.sharePercent}%）` : `- 最活跃地域：暂无数据`,
      topAct ? `- 最热门功能：${topAct.label}（${topAct.count} 次）` : `- 最热门功能：暂无数据`,
      ``,
      `二、系统运维与巡检结论`,
      ...(checkup?.checks || []).map(
        (c, i) => `${i + 1}. [${STATUS_META[c.status]?.label || c.status}] ${c.title}：${c.detail}`
      )
    ];
    return lines.join('\n');
  }, [analytics, checkup, dashboard, score]);

  const handleCopyReport = async () => {
    const ok = await copyTextReliable(dailyReportText);
    if (ok) {
      setNotice('已复制纯中文运营简报到剪贴板');
    } else {
      setError('浏览器拒绝访问剪贴板，请手动选中下方简报文本复制');
    }
  };

  const handleExportFullExcel = () => {
    const today = new Date().toISOString().slice(0, 10);
    const code = `LX-CHK-${today.replace(/-/g, '')}`;
    const meta = `报表编号：${code}   ｜   巡检日期：${today}   ｜   综合评分：${score ?? 0} 分   ｜   制表单位：流匣运营管理平台`;
    const sum = analytics?.summary;
    downloadXlsxWorkbook(`流匣全量运营与体检报表_${today}.xlsx`, [
      {
        name: '系统体检与总览',
        title: '流匣平台系统深度体检与健康评估报告',
        subtitle: meta,
        columns: [
          { header: '巡检与核验项目', width: 24, align: 'left' },
          { header: '核验结果', width: 14, align: 'center', semanticStatus: true },
          { header: '指标读数', width: 16, align: 'right' },
          { header: '巡检详情与评估说明', width: 52, align: 'left' }
        ],
        rows: [
          ['系统综合健康评分', (score ?? 0) >= 90 ? '优秀' : (score ?? 0) >= 75 ? '预警' : '异常', `${score ?? 0} / 100 分`, `巡检完成时间：${formatLocalTime(checkup?.checkedAt)}`],
          ['用户文件零落盘合规', (checkup?.storedUserBytes ?? 0) === 0 ? '合规' : '异常', `${checkup?.storedUserBytes ?? 0} 字节`, '所有直连与流式转发均不写入服务端磁盘'],
          ['累计独立访客规模', '正常', sum?.totalUniqueUsers ?? 0, `今日活跃 ${sum?.todayUniqueUsers ?? 0} 人，近七日活跃 ${sum?.weekUniqueUsers ?? 0} 人，回访率 ${sum?.returnVisitorRate ?? 0}%`],
          ['安装包累计分发量', '正常', dashboard?.totalDownloads ?? 0, `今日下载 ${sum?.todayDownloads ?? 0} 次，覆盖 ${sum?.provinceCount ?? 0} 个省份及地区`],
          ['平均页面停留时长', '正常', `${sum?.avgDwellSec ?? 0} 秒`, '按真实离页心跳口径统计'],
          ...(checkup?.checks || []).map((c) => [c.title, STATUS_META[c.status]?.label || c.status, '自动巡检', c.detail])
        ]
      },
      {
        name: '各省活跃分布',
        title: '全国各省份及地区访客活跃排行表',
        subtitle: meta,
        showTotals: true,
        columns: [
          { header: '排名', width: 10, align: 'center', format: 'int' },
          { header: '省份 / 地区', width: 22, align: 'left' },
          { header: '独立访客数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '累计互动次数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '全国占比', width: 14, format: 'percent' }
        ],
        rows: (analytics?.provinceStats || []).map((p, i) => [
          i + 1,
          p.province,
          p.uniqueVisitors,
          p.events,
          p.sharePercent
        ])
      },
      {
        name: '近14日访问趋势',
        title: '近 14 日访问、互动与安装包下载趋势表',
        subtitle: meta,
        showTotals: true,
        columns: [
          { header: '统计日期', width: 18, align: 'center' },
          { header: '独立访客数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '累计互动次数', width: 16, format: 'int', aggregate: 'sum' },
          { header: '安装包下载量', width: 16, format: 'int', aggregate: 'sum' }
        ],
        rows: (analytics?.dailyTrend || []).map((pt) => [
          pt.date,
          pt.uniqueVisitors,
          pt.totalEvents,
          pt.downloads
        ])
      },
      {
        name: '版本发布台账',
        title: '流匣安卓正式版发布管理台账',
        subtitle: meta,
        showTotals: true,
        columns: [
          { header: '版本名称', width: 14, align: 'center' },
          { header: '版本编码', width: 11, align: 'center', format: 'int' },
          { header: '目标架构', width: 16, align: 'center' },
          { header: '安装包体积', width: 14, align: 'right' },
          { header: '灰度比例', width: 12, format: 'percentInt' },
          { header: '累计下载', width: 14, format: 'int', aggregate: 'sum' },
          { header: '发布时间', width: 22, align: 'center' }
        ],
        rows: releases.map((r) => [
          r.versionName,
          r.versionCode,
          r.abi === 'arm64-v8a' ? '64 位主流架构' : r.abi === 'armeabi-v7a' ? '32 位兼容架构' : '全架构通用',
          formatBytes(r.fileSize),
          r.rolloutPercent,
          r.downloadCount,
          formatLocalTime(r.createdAt)
        ])
      }
    ]);
    setNotice('已导出正式版 4 工作表体检与运营报表（.xlsx）');
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconHeartPulse size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">系统深度体检与运营简报中心</h1>
            <p className="admin-hero-sub">
              实时巡检零落盘保障、数据库完整性、双架构安装包与异常工单；支持一键本地导出多工作表标准 Excel 报表
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => runCheckup(false)} disabled={loading}>
            <IconRefresh size={14} />
            <span>{loading ? '正在巡检...' : '重新执行体检'}</span>
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleExportFullExcel} disabled={!checkup}>
            <IconSheet size={15} />
            <span>导出多表运营 Excel</span>
          </button>
        </div>
      </header>

      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      <section className="admin-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
            <div
              className="admin-score-ring"
              style={{
                background: `conic-gradient(${ringColor} ${(score ?? 0) * 3.6}deg, var(--adm-tile, #f3f2ee) 0deg)`
              }}
            >
              <div className="admin-score-inner">
                <strong className="tabular" style={{ fontSize: 28, color: 'var(--adm-ink)', lineHeight: 1.1 }}>
                  {score === null ? '—' : score}
                </strong>
                <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                  {score === null ? '巡检中' : '健康评分'}
                </span>
              </div>
            </div>

            <div style={{ display: 'grid', gap: 6 }}>
              <h2 style={{ fontSize: 18 }}>
                {score === null
                  ? '正在执行全链路系统体检...'
                  : score >= 90
                    ? '系统整体运行状态优秀'
                    : score >= 70
                      ? '系统运行平稳，存在少量待优化项'
                      : '检测到高优先级待处理风险'}
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--adm-ink-2)' }}>
                最近巡检时间：{formatLocalTime(checkup?.checkedAt)} · 共完成 {checkup?.checks.length ?? 0} 项核心维度校验
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBlockStart: 2 }}>
                <span className="badge badge-success">用户文件服务端落盘：{checkup?.storedUserBytes ?? 0} 字节</span>
                <span className="badge">导出表格全部在浏览器本地生成，绝不占用服务器空间</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="admin-kpi-grid admin-kpi-grid-3">
        {(checkup?.checks || []).map((item) => {
          const meta = STATUS_META[item.status] || STATUS_META.ok;
          return (
            <article key={item.key} className="admin-card" style={{ gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <h3 style={{ fontSize: 15, fontWeight: 600 }}>{item.title}</h3>
                <span className={`badge ${meta.cls}`}>{meta.label}</span>
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--adm-ink-2)', lineHeight: 1.65 }}>{item.detail}</p>
              <div style={{ marginBlockStart: 'auto', paddingBlockStart: 4 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onJumpTab((item.actionTab as AdminTab) || 'dashboard')}
                >
                  前往对应模块查看
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">自动生成的中文运营日报</h2>
            <p className="admin-card-sub">实时汇总最新真实数据与巡检结论，支持一键复制发群或导出归档（不存服务器）</p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleCopyReport()}>
            <IconCopy size={14} />
            <span>一键复制文字简报</span>
          </button>
        </div>
        <pre
          style={{
            margin: 0,
            padding: '15px 18px',
            borderRadius: 10,
            background: 'var(--adm-surface-soft)',
            border: '1px solid var(--adm-border)',
            fontSize: 13,
            lineHeight: 1.75,
            color: 'var(--adm-ink)',
            whiteSpace: 'pre-wrap',
            fontFamily: 'var(--font-sans)'
          }}
        >
          {dailyReportText}
        </pre>
      </section>
    </div>
  );
}
