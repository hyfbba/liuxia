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

type DiagTab = 'groups' | 'list' | 'analyzer' | 'audit';

const SEVERITY_BADGE: Record<string, { label: string; cls: string }> = {
  fatal: { label: '致命闪退', cls: 'badge-danger' },
  error: { label: '功能异常', cls: 'badge-warning' },
  warn: { label: '网络/警告', cls: 'badge-accent' },
  info: { label: '用户反馈', cls: 'badge-success' }
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  open: { label: '待处理', cls: 'badge-danger' },
  investigating: { label: '排查中', cls: 'badge-warning' },
  resolved: { label: '已修复', cls: 'badge-success' },
  ignored: { label: '已忽略', cls: '' }
};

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
      const desc = isGlassOrRender ? '低功耗液态玻璃模式' : '禁用 HEVC 硬编并限制 1080p';
      await api.adminCreateCloudConfig({
        ruleName: `自动降级_${c.deviceBrand || 'all'}_${c.deviceModel || 'all'}`.slice(0, 48),
        brandPattern: c.deviceBrand || '*',
        modelPattern: c.deviceModel || '*',
        minSdk,
        maxSdk,
        configJson,
        priority: 10,
        enabled: true
      });
      setActionTip(`已为机型「${c.deviceBrand || '*'} ${c.deviceModel || '*'}」一键下发云控降级规则（${desc}）`);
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

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(crashes, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `liuxia-diagnostics-${Date.now()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const handlePruneResolved = async () => {
    if (!window.confirm('确认永久清理所有「已修复」与「已忽略」的诊断日志吗？')) return;
    setBusy(true);
    setActionTip('');
    setErrorTip('');
    try {
      const res = await api.adminPruneResolvedCrashes();
      setActionTip(`已清理 ${res.deleted} 条已解决/已忽略的诊断记录`);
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
    <div style={{ display: 'grid', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22 }}>智能日志解析与审计</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            自动识别崩溃根因、高亮定位业务代码行、按指纹聚类相同问题，支持粘贴原始日志即时解析
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleExportJson}>
            导出 JSON
          </button>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void handlePruneResolved()}>
            清理已解决
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={loadData}>
            刷新日志
          </button>
        </div>
      </div>

      {actionTip && <div className="notice-banner notice-banner-success">{actionTip}</div>}
      {errorTip && <div className="notice-banner notice-banner-danger">{errorTip}</div>}

      {/* Balanced 4-Column Architectural Hairline Strip */}
      <div className="metric-strip" role="region" aria-label="诊断指标摘要">
        <div className="metric-cell">
          <div className="metric-cell-head"><span>累计诊断上报</span></div>
          <div className="metric-cell-value">{summary.totalCount}</div>
          <div className="metric-cell-sub">已修复关闭 {summary.resolvedCount}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>待处理问题</span>
            {summary.openCount > 0 && <span className="status-dot" style={{ color: 'var(--danger)' }} />}
          </div>
          <div className="metric-cell-value" style={{ color: summary.openCount > 0 ? 'var(--danger)' : undefined }}>
            {summary.openCount}
          </div>
          <div className="metric-cell-sub">包含排查中工单</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>致命闪退记录</span></div>
          <div className="metric-cell-value" style={{ color: summary.fatalCount > 0 ? 'var(--danger)' : undefined }}>
            {summary.fatalCount}
          </div>
          <div className="metric-cell-sub">自动抓取崩溃现场</div>
        </div>
        <div className="metric-cell">
          <div className="metric-cell-head"><span>聚合独立问题</span></div>
          <div className="metric-cell-value">{summary.uniqueGroups}</div>
          <div className="metric-cell-sub">按异常指纹自动归并</div>
        </div>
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
              <div key={g.fingerprint} className="panel" style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap' }}>
                  <div style={{ display: 'grid', gap: 6, flex: 1, minInlineSize: 240 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span className={`badge ${sev.cls}`}>{sev.label}</span>
                      <span className="badge">{g.category}</span>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                        #{g.fingerprint}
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
                      {g.affectedModels} 款机型 · v{g.latestVersion}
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
            <div className="panel" style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 36, fontSize: 13.5 }}>
              当前暂无客户端异常上报。手机端在「我的 → 上传诊断日志」提交后，将自动聚类并生成中文根因定位。
            </div>
          )}
        </section>
      )}

      {/* TAB 2: All Logs + Root-Cause Inspector */}
      {tab === 'list' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="panel" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', padding: '14px 16px' }}>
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
              <option value="warn">网络/警告</option>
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
              placeholder="搜索机型、异常类、堆栈关键字或用户描述..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadData();
              }}
            />
            {fpFilter && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFpFilter('')}>
                清除 #{fpFilter}
              </button>
            )}
            <button type="button" className="btn btn-primary btn-sm" onClick={loadData}>
              筛选
            </button>
          </div>

          <div tabIndex={0} role="region" aria-label="客户端诊断日志明细表" className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>工单 / 时间</th>
                  <th>级别 / 状态</th>
                  <th>分类与自动解析摘要</th>
                  <th>机型与版本</th>
                  <th>定位代码</th>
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
                        background: selectedCrash?.id === c.id ? 'var(--surface-console)' : undefined,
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
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>
                          v{c.appVersion} · API {c.androidSdk}
                        </div>
                      </td>
                      <td data-label="定位代码" className="mono" style={{ fontSize: 12 }}>
                        {c.rootCauseFrame || c.module}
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
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 26 }}>
                      暂无符合条件的诊断日志
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selectedCrash && (
            <section className="panel" style={{ display: 'grid', gap: 16, borderColor: 'var(--ink-primary)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h2 style={{ fontSize: 17 }}>
                    工单 #{selectedCrash.id} · {selectedCrash.category}
                  </h2>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                    指纹 #{selectedCrash.fingerprint} · {selectedCrash.deviceBrand} {selectedCrash.deviceModel} · API{' '}
                    {selectedCrash.androidSdk} · v{selectedCrash.appVersion} · {formatLocalTime(selectedCrash.createdAt)}
                  </div>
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
                  <div style={{ fontSize: 13, fontWeight: 600 }}>关键调用栈（已高亮 com.liuxia.* 业务代码行）</div>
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
                  placeholder="填写排查结论或修复版本号（如 v1.3.0 已修复）"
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
        <section className="panel" style={{ display: 'grid', gap: 16 }}>
          <div>
            <h2 style={{ fontSize: 16 }}>在线原始日志智能解析器</h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
              拖入 .txt/.log 日志文件或粘贴 Android / WebRTC / Media3 堆栈，实时返回中文根因定位与修复建议
            </p>
          </div>

          <FileDropInput
            id="admin-raw-log-file"
            label="拖入本地诊断日志文件（.txt / .log），或在下方直接粘贴"
            hint="文件仅在当前解析请求中处理，超出 64 KB 会自动截取前段，不会落盘保存"
            accept=".txt,.log,text/plain"
            file={rawLogFile}
            onChange={async (f) => {
              setRawLogFile(f);
              if (!f) return;
              try {
                // Slice raw File before reading text so multi-hundred-MB logs never spike browser RAM
                // and JSON-escaped payloads stay safely below the server's 128 KB request body cap.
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
            placeholder="在此粘贴崩溃堆栈、logcat 输出或流匣运行轨迹..."
            value={rawLogInput}
            onChange={(e) => setRawLogInput(e.target.value)}
          />

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input"
              style={{ flex: 1, minInlineSize: 220 }}
              placeholder="可选：补充现象描述（如“红米手机压缩 4K 视频报错”）"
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
                  {liveAnalysis.exceptionClass} · #{liveAnalysis.fingerprint}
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

      {/* TAB 4: Admin Audit Logs */}
      {tab === 'audit' && (
        <div tabIndex={0} role="region" aria-label="后台审计日志表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>管理员</th>
                <th>操作项</th>
                <th>目标</th>
                <th>来源地址</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <th className="mono" style={{ fontSize: 12 }}>
                    {formatLocalTime(l.createdAt)}
                  </th>
                  <td data-label="管理员">{l.adminUser}</td>
                  <td data-label="操作项" className="mono">
                    {l.action}
                  </td>
                  <td data-label="目标">{l.target}</td>
                  <td data-label="来源地址" className="mono">
                    {l.ip}
                  </td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                    暂无审计日志
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
