import { useEffect, useState } from 'react';
import {
  api,
  formatLocalTime,
  type AuditLogInfo,
  type CrashReportInfo,
  type DiagnosticsSummary,
  type IssueGroupInfo,
  type ParsedLogAnalysis
} from '../../api/client';
import { FileDropInput } from '../../components/FileDropInput';
import { IconSheet, IconTerminal } from '../../components/Icons';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { AnimatedNumber } from './AdminWidgets';

type DiagTab = 'groups' | 'list' | 'analyzer' | 'audit';

const SEVERITY_BADGE: Record<string, { label: string; cls: string }> = {
  fatal: { label: '致命闪退', cls: 'badge-danger' },
  error: { label: '功能异常', cls: 'badge-warning' },
  warn: { label: '网络警告', cls: 'badge-accent' },
  info: { label: '用户反馈', cls: 'badge-success' }
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  open: { label: '待处理', cls: 'badge-danger' },
  investigating: { label: '排查中', cls: 'badge-warning' },
  resolved: { label: '已修复', cls: 'badge-success' },
  ignored: { label: '已忽略', cls: '' }
};

const MODULE_LABELS: Record<string, string> = {
  transfer: '跨端互传',
  docscan: '文档扫描',
  media: '音视频工坊',
  vault: '离线加密箱',
  app: '主程序',
  network: '网络连接',
  updater: '版本更新',
  profile: '个人中心'
};

const AUDIT_ACTION_LABELS: Record<string, { label: string; cls: string }> = {
  'admin.login': { label: '管理员登录', cls: 'badge-success' },
  'admin.logout': { label: '退出后台登录', cls: '' },
  'admin.credentials.update': { label: '修改账号密码', cls: 'badge-warning' },
  'analytics.visit.delete': { label: '删除单条访客', cls: 'badge-warning' },
  'analytics.clear': { label: '批量清理访客', cls: 'badge-danger' },
  'announcement.create': { label: '发布新公告', cls: 'badge-success' },
  'announcement.update': { label: '更新公告内容', cls: 'badge-accent' },
  'announcement.delete': { label: '删除公告', cls: 'badge-danger' },
  'relay.settings.update': { label: '修改中继流控', cls: 'badge-warning' },
  'relay.session.disconnect': { label: '强断中继会话', cls: 'badge-danger' },
  'release.create': { label: '发布新版安装包', cls: 'badge-success' },
  'release.update': { label: '调整版本灰度', cls: 'badge-accent' },
  'release.delete': { label: '删除历史版本', cls: 'badge-danger' },
  'resource.upsert': { label: '上传按需资源包', cls: 'badge-success' },
  'resource.toggle': { label: '启停资源包', cls: 'badge-accent' },
  'resource.delete': { label: '删除资源包', cls: 'badge-danger' },
  'cloudcfg.create': { label: '新增云控规则', cls: 'badge-success' },
  'cloudcfg.update': { label: '编辑云控规则', cls: 'badge-accent' },
  'cloudcfg.delete': { label: '删除云控规则', cls: 'badge-danger' },
  'crash.status.update': { label: '更新工单状态', cls: 'badge-accent' },
  'crash.group.update': { label: '批量标记问题组', cls: 'badge-success' },
  'crash.delete': { label: '删除诊断工单', cls: 'badge-danger' },
  'crash.prune': { label: '清理已解决日志', cls: 'badge-warning' }
};

function humanizeAuditTarget(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '系统默认';
  if (s === 'relay_settings') return '跨网中继流控策略';
  if (s === 'resolved') return '全部已修复与已忽略记录';
  if (s === 'all') return '全部访问统计记录';
  if (s.startsWith('older_than:')) {
    const days = s.replace('older_than:', '').replace('d', '');
    return `${days} 天前历史记录`;
  }
  if (s.startsWith('ip:')) {
    return `指定地址 ${s.slice(3)}`;
  }
  return s
    .replace(/-arm64-v8a$/i, '（64位主流架构）')
    .replace(/-armeabi-v7a$/i, '（32位兼容架构）')
    .replace(/-universal$/i, '（全架构通用）');
}

function sliceToMaxUtf8Bytes(input: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(input);
  if (encoded.byteLength <= maxBytes) return input;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return decoder.decode(encoded.subarray(0, maxBytes));
}

export function CrashesPanel() {
  const [tab, setTab] = useState<DiagTab>('groups');
  const [crashes, setCrashes] = useState<CrashReportInfo[]>([]);
  const [groups, setGroups] = useState<IssueGroupInfo[]>([]);
  const [summary, setSummary] = useState<DiagnosticsSummary>({
    totalCount: 0,
    openCount: 0,
    fatalCount: 0,
    resolvedCount: 0,
    uniqueGroups: 0
  });
  const [logs, setLogs] = useState<AuditLogInfo[]>([]);

  const [severityFilter, setSeverityFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [fpFilter, setFpFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedCrash, setSelectedCrash] = useState<CrashReportInfo | null>(null);
  const [editStatus, setEditStatus] = useState('open');
  const [editNote, setEditNote] = useState('');
  const [actionTip, setActionTip] = useState('');
  const [errorTip, setErrorTip] = useState('');
  const [busy, setBusy] = useState(false);

  const [rawLogFile, setRawLogFile] = useState<File | null>(null);
  const [rawLogInput, setRawLogInput] = useState('');
  const [rawNoteInput, setRawNoteInput] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [liveAnalysis, setLiveAnalysis] = useState<ParsedLogAnalysis | null>(null);

  const loadData = () => {
    api
      .adminListCrashes({
        severity: severityFilter !== 'all' ? severityFilter : undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        fingerprint: fpFilter || undefined,
        q: searchQuery.trim() || undefined,
        limit: 100
      })
      .then((res) => {
        setCrashes(res.crashes || []);
        setGroups(res.groups || []);
        if (res.summary) setSummary(res.summary);
        if (selectedCrash) {
          const fresh = (res.crashes || []).find((c) => c.id === selectedCrash.id);
          setSelectedCrash(fresh || null);
        }
      })
      .catch((err) => setErrorTip(err instanceof Error ? err.message : '读取诊断日志失败'));
    api.adminListAuditLogs().then((res) => setLogs(res.logs || [])).catch(() => {});
  };

  useEffect(() => {
    loadData();
  }, [severityFilter, statusFilter, fpFilter]);

  const openCrashDetail = (c: CrashReportInfo) => {
    setSelectedCrash(c);
    setEditStatus(c.status || 'open');
    setEditNote(c.adminNote || '');
    setActionTip('');
    setErrorTip('');
  };

  const handleSaveCrashStatus = async () => {
    if (!selectedCrash || busy) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      await api.adminUpdateCrashStatus(selectedCrash.id, editStatus, editNote);
      setActionTip('处理状态与排查备注已保存');
      loadData();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveGroup = async (fp: string) => {
    if (busy) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      const res = await api.adminUpdateCrashGroupStatus(fp, 'resolved', '后台聚合一键标记已修复');
      setActionTip(`已将问题组 ${fp} 下共 ${res.affected} 条记录标记为「已修复」`);
      loadData();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '批量更新失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCloudRuleForCrash = async (c: CrashReportInfo) => {
    if (busy) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      const isGlassOrRender = /液态玻璃|渲染|gpu|render|shader|backdrop/i.test(
        `${c.category} ${c.errorType} ${c.diagnosisSummary}`
      );
      const minSdk = c.androidSdk > 0 ? Math.max(21, c.androidSdk - 1) : 21;
      const maxSdk = c.androidSdk > 0 ? Math.min(99, c.androidSdk + 1) : 37;
      const configJson = isGlassOrRender
        ? JSON.stringify({ lowPowerGlass: true })
        : JSON.stringify({ disableHevcHardware: true, maxVideoHeight: 1080 });
      const desc = isGlassOrRender ? '低功耗液态玻璃模式' : '关闭高压缩视频硬编并限制全高清画质';
      await api.adminCreateCloudConfig({
        ruleName: `自动降级_${c.deviceBrand || '全部'}_${c.deviceModel || '全部'}`.slice(0, 48),
        brandPattern: c.deviceBrand || '*',
        modelPattern: c.deviceModel || '*',
        minSdk,
        maxSdk,
        configJson,
        priority: 10,
        enabled: true
      });
      setActionTip(`已为机型「${c.deviceBrand || '全部品牌'} ${c.deviceModel || '全部机型'}」一键下发云控降级规则（${desc}）`);
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '下发云控规则失败');
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyzeRawLog = async () => {
    if (!rawLogInput.trim() && !rawNoteInput.trim()) return;
    setAnalyzing(true);
    setErrorTip('');
    try {
      const res = await api.adminAnalyzeLog({
        stackTrace: sliceToMaxUtf8Bytes(rawLogInput, 64 * 1024),
        userNote: rawNoteInput
      });
      setLiveAnalysis(res);
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '解析失败');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleExportExcel = () => {
    const today = new Date().toISOString().slice(0, 10);
    downloadXlsxWorkbook(`流匣诊断工单与审计日志_${today}.xlsx`, [
      {
        name: '客户端诊断工单',
        title: `流匣后台 · 客户端诊断与崩溃排查工单（${today} · 本地浏览器生成，不存服务器）`,
        columns: [
          { header: '工单号', width: 10 },
          { header: '上报时间', width: 21 },
          { header: '级别', width: 12 },
          { header: '处理状态', width: 12 },
          { header: '问题分类', width: 18 },
          { header: '机型与系统', width: 24 },
          { header: '应用版本', width: 12 },
          { header: '智能根因摘要', width: 38 },
          { header: '定位代码', width: 32 },
          { header: '排查备注', width: 24 }
        ],
        rows: crashes.map((c) => [
          c.id,
          formatLocalTime(c.createdAt),
          SEVERITY_BADGE[c.severity]?.label || c.severity,
          STATUS_BADGE[c.status]?.label || c.status,
          c.category,
          `${c.deviceBrand} ${c.deviceModel} (接口 ${c.androidSdk})`,
          c.appVersion,
          c.diagnosisSummary || c.errorType,
          c.rootCauseFrame || MODULE_LABELS[c.module] || c.module,
          c.adminNote || '—'
        ])
      },
      {
        name: '后台操作审计日志',
        title: `流匣后台 · 管理员操作安全审计日志（${today}）`,
        columns: [
          { header: '操作时间', width: 21 },
          { header: '管理员账号', width: 15 },
          { header: '操作类型', width: 18 },
          { header: '变更对象', width: 30 },
          { header: '操作来源地址', width: 18 }
        ],
        rows: logs.map((l) => [
          formatLocalTime(l.createdAt),
          l.adminUser,
          AUDIT_ACTION_LABELS[l.action]?.label || l.action,
          humanizeAuditTarget(l.target),
          l.ip
        ])
      }
    ]);
    setActionTip('已在本地浏览器生成排版完整的诊断与审计 Excel 文件（.xlsx），服务器零留存');
  };

  const handlePruneResolved = async () => {
    if (!window.confirm('确认永久清理所有「已修复」与「已忽略」的诊断日志吗？')) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      const res = await api.adminPruneResolvedCrashes();
      setActionTip(`已清理 ${res.deleted} 条已解决或已忽略的诊断记录`);
      loadData();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '清理失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSingleCrash = async (crashId: number) => {
    if (!window.confirm(`确认删除诊断工单 #${crashId} 吗？`)) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      await api.adminDeleteCrash(crashId);
      setSelectedCrash(null);
      setActionTip(`已删除工单 #${crashId}`);
      loadData();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '删除记录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconTerminal size={20} />
          </span>
          <div>
            <h1 className="admin-hero-title">智能日志解析与操作审计</h1>
            <p className="admin-hero-sub">
              自动识别崩溃根因、高亮定位业务代码行、按指纹聚类相同问题，并全程记录管理员操作审计轨迹
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleExportExcel}>
            <IconSheet size={15} />
            <span>导出 Excel 表格</span>
          </button>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void handlePruneResolved()}>
            清理已解决
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={loadData}>
            刷新日志
          </button>
        </div>
      </header>

      {actionTip && <div className="notice-banner notice-banner-success">{actionTip}</div>}
      {errorTip && <div className="notice-banner notice-banner-danger">{errorTip}</div>}

      {/* 4 Clean Enterprise KPI Cards (Zero Stripes/Dots) */}
      <div className="admin-kpi-grid" role="region" aria-label="诊断指标摘要">
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>累计诊断上报</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={summary.totalCount} /></div>
          <div className="admin-kpi-sub">已修复并关闭 {summary.resolvedCount} 条</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>待处理问题</span></div>
          <div className="admin-kpi-value" style={{ color: summary.openCount > 0 ? 'var(--danger)' : undefined }}>
            <AnimatedNumber value={summary.openCount} />
          </div>
          <div className="admin-kpi-sub">包含排查中与未认领工单</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>致命闪退记录</span></div>
          <div className="admin-kpi-value" style={{ color: summary.fatalCount > 0 ? 'var(--danger)' : undefined }}>
            <AnimatedNumber value={summary.fatalCount} />
          </div>
          <div className="admin-kpi-sub">由客户端异常捕获器自动上报</div>
        </article>

        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>聚合独立问题</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={summary.uniqueGroups} /></div>
          <div className="admin-kpi-sub">相同根因自动归并去重</div>
        </article>
      </div>

      {/* Architectural Underline Tabs */}
      <div role="tablist" aria-label="诊断中心视图切换" className="underline-tabs">
        {[
          { id: 'groups' as DiagTab, label: '问题指纹聚合', count: groups.length },
          { id: 'list' as DiagTab, label: '全部日志明细', count: crashes.length },
          { id: 'analyzer' as DiagTab, label: '在线粘贴日志解析', count: null },
          { id: 'audit' as DiagTab, label: '后台操作审计', count: logs.length }
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className="underline-tab"
            onClick={() => setTab(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== null && <span className="tab-count">{item.count}</span>}
          </button>
        ))}
      </div>

      {/* TAB 1: Automatic Fingerprint Issue Clustering */}
      {tab === 'groups' && (
        <section style={{ display: 'grid', gap: 12 }}>
          {groups.map((g) => {
            const sev = SEVERITY_BADGE[g.severity] || SEVERITY_BADGE.error;
            return (
              <div key={g.fingerprint} className="admin-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap' }}>
                  <div style={{ display: 'grid', gap: 6, flex: 1, minInlineSize: 240 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className={`badge ${sev.cls}`}>{sev.label}</span>
                      <span className="badge">{g.category}</span>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                        指纹 #{g.fingerprint}
                      </span>
                    </div>
                    <div style={{ fontSize: 15.5, fontWeight: 600 }}>{g.diagnosisSummary}</div>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      定位：{g.rootCauseFrame}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>建议：{g.suggestedFix}</div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
                    <div className="tabular" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                      累计 <strong style={{ color: 'var(--ink-primary)' }}>{g.count}</strong> 次（待处理 {g.openCount}）·{' '}
                      {g.affectedModels} 款机型 · 版本 {g.latestVersion}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setSearchQuery('');
                          setSeverityFilter('all');
                          setStatusFilter('all');
                          setFpFilter(g.fingerprint);
                          setTab('list');
                        }}
                      >
                        查看明细
                      </button>
                      {g.openCount > 0 && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => void handleResolveGroup(g.fingerprint)}
                        >
                          批量标记已修复
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {groups.length === 0 && (
            <div className="admin-card">
              <div className="admin-empty-state">
                当前暂无客户端异常上报。手机端在「我的 → 上传诊断日志」提交后，将自动聚类并生成中文根因定位。
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: All Logs + Root-Cause Inspector */}
      {tab === 'list' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="admin-card" style={{ padding: '14px 18px' }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="select"
                style={{ maxInlineSize: 148 }}
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                aria-label="按级别筛选"
              >
                <option value="all">全部级别</option>
                <option value="fatal">致命闪退</option>
                <option value="error">功能异常</option>
                <option value="warn">网络警告</option>
                <option value="info">用户反馈</option>
              </select>
              <select
                className="select"
                style={{ maxInlineSize: 148 }}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="按状态筛选"
              >
                <option value="all">全部状态</option>
                <option value="open">待处理</option>
                <option value="investigating">排查中</option>
                <option value="resolved">已修复</option>
                <option value="ignored">已忽略</option>
              </select>
              <input
                type="search"
                className="input"
                style={{ flex: 1, minInlineSize: 200 }}
                placeholder="搜索机型、异常关键字或用户描述..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') loadData();
                }}
              />
              {fpFilter && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFpFilter('')}>
                  清除指纹 #{fpFilter}
                </button>
              )}
              <button type="button" className="btn btn-primary btn-sm" onClick={loadData}>
                筛选
              </button>
            </div>
          </div>

          <section className="admin-card" style={{ padding: 0 }}>
            <div tabIndex={0} role="region" aria-label="客户端诊断日志明细表" className="table-wrapper" style={{ border: 'none' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>工单 / 时间</th>
                    <th>级别 / 状态</th>
                    <th>分类与自动解析摘要</th>
                    <th>机型与版本</th>
                    <th>所属模块与定位</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {crashes.map((c) => {
                    const sev = SEVERITY_BADGE[c.severity] || SEVERITY_BADGE.error;
                    const st = STATUS_BADGE[c.status] || STATUS_BADGE.open;
                    return (
                      <tr
                        key={c.id}
                        style={{
                          background: selectedCrash?.id === c.id ? '#f0fdfa' : undefined,
                          cursor: 'pointer'
                        }}
                        onClick={() => openCrashDetail(c)}
                      >
                        <th className="mono" style={{ fontSize: 12 }}>
                          #{c.id} · {formatLocalTime(c.createdAt).slice(5)}
                        </th>
                        <td data-label="级别 / 状态">
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            <span className={`badge ${sev.cls}`}>{sev.label}</span>
                            <span className={`badge ${st.cls}`}>{st.label}</span>
                          </div>
                        </td>
                        <td data-label="分类与自动解析摘要" style={{ maxInlineSize: 320 }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{c.category}</div>
                          <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                            {c.diagnosisSummary || c.errorType}
                          </div>
                        </td>
                        <td data-label="机型与版本">
                          {c.deviceBrand} {c.deviceModel}
                          <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>
                            版本 {c.appVersion} · 系统接口 {c.androidSdk}
                          </div>
                        </td>
                        <td data-label="所属模块与定位" style={{ fontSize: 12 }}>
                          <span className="badge">{MODULE_LABELS[c.module] || c.module}</span>
                          {c.rootCauseFrame && (
                            <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                              {c.rootCauseFrame}
                            </div>
                          )}
                        </td>
                        <td data-label="操作">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              openCrashDetail(c);
                            }}
                          >
                            查看解析
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {crashes.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 28 }}>
                        暂无符合条件的诊断日志
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {selectedCrash && (
            <section className="admin-card" style={{ borderColor: 'var(--brand-celadon)' }}>
              <div className="admin-card-head">
                <div>
                  <h2 className="admin-card-title">
                    工单 #{selectedCrash.id} · {selectedCrash.category}
                  </h2>
                  <p className="admin-card-sub">
                    指纹 #{selectedCrash.fingerprint} · {selectedCrash.deviceBrand} {selectedCrash.deviceModel} · 系统接口{' '}
                    {selectedCrash.androidSdk} · 版本 {selectedCrash.appVersion} · {formatLocalTime(selectedCrash.createdAt)}
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {selectedCrash.recommendCloudRule && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void handleCreateCloudRuleForCrash(selectedCrash)}
                    >
                      一键下发该机型云控降级规则
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() => void handleDeleteSingleCrash(selectedCrash.id)}
                  >
                    删除记录
                  </button>
                </div>
              </div>

              <div className="diagnosis-callout">
                <div style={{ fontWeight: 600, color: 'var(--ink-primary)', fontSize: 14.5 }}>
                  根因结论：{selectedCrash.diagnosisSummary}
                </div>
                <div style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>
                  <strong style={{ color: 'var(--ink-primary)' }}>修复建议：</strong>
                  {selectedCrash.suggestedFix}
                </div>
                <div className="mono" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  <strong style={{ color: 'var(--ink-primary)' }}>定位代码：</strong>
                  {selectedCrash.rootCauseFrame}
                </div>
                {selectedCrash.userNote && (
                  <div style={{ fontSize: 13, color: 'var(--ink-primary)', paddingBlockStart: 4 }}>
                    <strong>用户附言：</strong>
                    {selectedCrash.userNote}
                  </div>
                )}
              </div>

              {selectedCrash.highlightedFrames && selectedCrash.highlightedFrames.length > 0 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>关键调用栈（已高亮业务代码定位行）</div>
                  <div className="stack-terminal mono">
                    {selectedCrash.highlightedFrames.map((f, i) => (
                      <div key={i} className={f.isAppFrame ? 'stack-frame-app' : undefined}>
                        {f.raw}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <details>
                <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                  展开完整脱敏日志与运行轨迹（{selectedCrash.stackTrace.length} 字符）
                </summary>
                <pre
                  className="mono"
                  style={{
                    marginBlockStart: 10,
                    padding: 14,
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-console)',
                    border: '1px solid var(--border-hairline)',
                    fontSize: 12,
                    overflowX: 'auto',
                    whiteSpace: 'pre-wrap',
                    maxBlockSize: 300
                  }}
                >
                  {selectedCrash.stackTrace || '（无堆栈内容）'}
                </pre>
              </details>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  className="select"
                  style={{ maxInlineSize: 150 }}
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value)}
                >
                  <option value="open">待处理</option>
                  <option value="investigating">排查中</option>
                  <option value="resolved">已修复</option>
                  <option value="ignored">已忽略</option>
                </select>
                <input
                  className="input"
                  style={{ flex: 1, minInlineSize: 220 }}
                  placeholder="填写排查结论或修复版本号（例如：版本 1.3.2 已修复）"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                />
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void handleSaveCrashStatus()}>
                  保存处理状态
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 3: Live Paste / Upload Log Instant Analyzer */}
      {tab === 'analyzer' && (
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">在线原始日志智能解析器</h2>
              <p className="admin-card-sub">
                拖入本地日志文件或粘贴客户端崩溃堆栈与传输轨迹，实时返回中文根因定位与修复建议
              </p>
            </div>
            <span className="admin-card-pill">不落盘即时分析</span>
          </div>

          <FileDropInput
            id="admin-raw-log-file"
            label="拖入本地诊断日志文件（纯文本日志），或在下方直接粘贴"
            hint="文件仅在当前解析请求中处理，超出 64 千字节会自动截取前段，不会落盘保存"
            accept=".txt,.log,text/plain"
            file={rawLogFile}
            onChange={async (f) => {
              setRawLogFile(f);
              if (!f) return;
              try {
                const txt = await f.slice(0, 64 * 1024).text();
                setRawLogInput(sliceToMaxUtf8Bytes(txt, 64 * 1024));
                setErrorTip('');
              } catch (err) {
                setErrorTip(err instanceof Error ? `读取日志文件失败：${err.message}` : '读取日志文件失败');
              }
            }}
          />

          <textarea
            className="textarea mono"
            rows={8}
            placeholder="在此粘贴崩溃堆栈、系统日志输出或流匣运行轨迹..."
            value={rawLogInput}
            onChange={(e) => setRawLogInput(e.target.value)}
          />

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input"
              style={{ flex: 1, minInlineSize: 220 }}
              placeholder="可选：补充现象描述（如“红米手机压缩高清视频报错”）"
              value={rawNoteInput}
              onChange={(e) => setRawNoteInput(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={analyzing || (!rawLogInput.trim() && !rawNoteInput.trim())}
              onClick={() => void handleAnalyzeRawLog()}
            >
              {analyzing ? '正在解析...' : '立即智能解析'}
            </button>
          </div>

          {liveAnalysis && (
            <div className="diagnosis-callout" style={{ gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className={`badge ${(SEVERITY_BADGE[liveAnalysis.severity] || SEVERITY_BADGE.error).cls}`}>
                  {(SEVERITY_BADGE[liveAnalysis.severity] || SEVERITY_BADGE.error).label}
                </span>
                <span className="badge">{liveAnalysis.category}</span>
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  指纹 #{liveAnalysis.fingerprint}
                </span>
              </div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{liveAnalysis.diagnosisSummary}</div>
              <div className="mono" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                定位代码：{liveAnalysis.rootCauseFrame}
              </div>
              <div style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>
                <strong style={{ color: 'var(--ink-primary)' }}>修复建议：</strong>
                {liveAnalysis.suggestedFix}
              </div>
              {liveAnalysis.highlightedFrames.length > 0 && (
                <div className="stack-terminal mono">
                  {liveAnalysis.highlightedFrames.map((f, i) => (
                    <div key={i} className={f.isAppFrame ? 'stack-frame-app' : undefined}>
                      {f.raw}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: Admin Audit Logs (100% Pure Chinese Action Badges) */}
      {tab === 'audit' && (
        <section className="admin-card" style={{ padding: 0 }}>
          <div style={{ padding: '18px 22px 12px', borderBlockEnd: '1px solid rgba(17,18,21,0.06)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <h2 className="admin-card-title">后台操作安全审计日志</h2>
              <p className="admin-card-sub">自动记录全部登录、发版、公告、流控与数据清理操作，不可篡改</p>
            </div>
            <span className="admin-card-pill">共 {logs.length} 条记录</span>
          </div>
          <div tabIndex={0} role="region" aria-label="后台审计日志表" className="table-wrapper" style={{ border: 'none' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>操作时间</th>
                  <th>管理员账号</th>
                  <th>操作类型</th>
                  <th>变更对象</th>
                  <th>操作来源地址</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => {
                  const meta = AUDIT_ACTION_LABELS[l.action] || { label: l.action, cls: '' };
                  return (
                    <tr key={l.id}>
                      <th className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                        {formatLocalTime(l.createdAt)}
                      </th>
                      <td data-label="管理员账号" style={{ fontWeight: 500 }}>{l.adminUser}</td>
                      <td data-label="操作类型">
                        <span className={`badge ${meta.cls}`}>{meta.label}</span>
                      </td>
                      <td data-label="变更对象">{humanizeAuditTarget(l.target)}</td>
                      <td data-label="操作来源地址" className="mono" style={{ fontSize: 12.5 }}>
                        {l.ip}
                      </td>
                    </tr>
                  );
                })}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 28 }}>
                      暂无后台操作审计记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
