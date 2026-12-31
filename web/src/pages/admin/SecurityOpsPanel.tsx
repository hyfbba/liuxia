import { useEffect, useState } from 'react';
import {
  api,
  formatLocalTime,
  type AlertConfigInfo,
  type AlertHistoryInfo,
  type BlockedIpInfo,
  type BlocklistCheckResult,
  type RetentionSettingsInfo
} from '../../api/client';
import { IconBell, IconDownload, IconShield, IconTrash } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';

const ALERT_EVENT_LABEL: Record<string, string> = {
  test: '通道测试',
  email_test: '测试邮件',
  daily_report: '定时状态日报',
  manual_report: '手动状态简报',
  crash: '崩溃异常',
  login_fail: '登录失败告警',
  admin_login: '后台登录提醒',
  feedback: '用户反馈',
  relay: '跨网中继',
  host_warn: '主机/证书预警',
  startup: '服务上线通知'
};

interface EmailPresetDef {
  id: string;
  label: string;
  host: string;
  port: number;
  security: 'ssl' | 'starttls';
  hint: string;
}

const EMAIL_PRESETS: EmailPresetDef[] = [
  { id: '163', label: '网易 163', host: 'smtp.163.com', port: 465, security: 'ssl', hint: '在 163 邮箱「设置 → POP3/SMTP/IMAP」开启「IMAP/SMTP 服务」获取 16 位授权码' },
  { id: 'qq', label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, security: 'ssl', hint: '在 QQ 邮箱「设置 → 账号/安全」开启「POP3/SMTP 服务」获取 16 位授权码' },
  { id: '126', label: '网易 126', host: 'smtp.126.com', port: 465, security: 'ssl', hint: '在 126 邮箱「设置 → POP3/SMTP/IMAP」开启「IMAP/SMTP 服务」获取 16 位授权码' },
  { id: 'aliyun', label: '阿里云邮箱', host: 'smtp.qiye.aliyun.com', port: 465, security: 'ssl', hint: '使用阿里云企业邮或个人邮箱三方客户端安全密码（465 SSL）' },
  { id: 'gmail', label: 'Gmail', host: 'smtp.gmail.com', port: 465, security: 'ssl', hint: '需在 Google 账号开启两步验证并生成 16 位应用专用密码' },
  { id: 'outlook', label: 'Outlook', host: 'smtp.office365.com', port: 587, security: 'starttls', hint: '使用 587 STARTTLS 与应用专用密码' },
  { id: 'custom', label: '自定义 SMTP', host: '', port: 465, security: 'ssl', hint: '云服务器封禁 25 端口，请使用 465（SSL）或 587（STARTTLS）' }
];

export function SecurityOpsPanel() {
  const live = useAdminLive();
  const [blocklist, setBlocklist] = useState<BlockedIpInfo[]>([]);
  const [activeBlockCount, setActiveBlockCount] = useState(0);
  const [newIp, setNewIp] = useState('');
  const [newReason, setNewReason] = useState('');
  const [newTtlHours, setNewTtlHours] = useState(24);
  const [addingBlock, setAddingBlock] = useState(false);
  const [pruningBlock, setPruningBlock] = useState(false);
  const [checkIpInput, setCheckIpInput] = useState('');
  const [checkingIp, setCheckingIp] = useState(false);
  const [checkResult, setCheckResult] = useState<BlocklistCheckResult | null>(null);

  const [alertCfg, setAlertCfg] = useState<AlertConfigInfo>({
    enabled: false,
    provider: 'feishu',
    webhookUrl: '',
    notifyCrash: true,
    notifyLoginFail: true,
    notifyFeedback: true,
    notifyRelay: false,
    emailEnabled: false,
    smtpProvider: '163',
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    smtpSecurity: 'ssl',
    smtpUsername: '',
    smtpPassword: '',
    smtpPasswordSet: false,
    emailFrom: '',
    emailTo: '',
    notifyAdminLogin: true,
    notifyHostWarn: true,
    notifyStartup: false,
    dailyReportEnabled: true,
    dailyReportHour: 21
  });
  const [emailPasswordDraft, setEmailPasswordDraft] = useState('');
  const [showEmailPass, setShowEmailPass] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [sendingReport, setSendingReport] = useState(false);

  const [alertHistory, setAlertHistory] = useState<AlertHistoryInfo[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'email' | 'webhook'>('all');
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<number[]>([]);
  const [deletingHistory, setDeletingHistory] = useState(false);
  const [savingAlert, setSavingAlert] = useState(false);
  const [testingAlert, setTestingAlert] = useState(false);

  const [retention, setRetention] = useState<RetentionSettingsInfo>({
    usageDays: 90,
    auditDays: 90,
    crashDays: 60,
    alertDays: 30,
    autoEnabled: true
  });
  const [savingRet, setSavingRet] = useState(false);
  const [pruning, setPruning] = useState(false);

  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadAll = (silent = false) => {
    Promise.allSettled([
      api.adminListBlocklist(),
      api.adminGetAlertConfig(),
      api.adminListAlertHistory(100),
      api.adminGetRetention()
    ]).then(([blRes, cfgRes, histRes, retRes]) => {
      if (blRes.status === 'fulfilled') {
        setBlocklist(blRes.value.items || []);
        setActiveBlockCount(blRes.value.activeCount ?? (blRes.value.items || []).filter((x) => !x.expired).length);
      }
      if (cfgRes.status === 'fulfilled' && !silent) setAlertCfg(cfgRes.value);
      if (histRes.status === 'fulfilled') {
        const nextHist = histRes.value.items || [];
        setAlertHistory(nextHist);
        setSelectedHistoryIds((prev) => prev.filter((id) => nextHist.some((h) => h.id === id)));
      }
      if (retRes.status === 'fulfilled' && !silent) setRetention(retRes.value);
    });
  };

  useEffect(() => {
    loadAll(false);
  }, []);

  useEffect(() => {
    if (live.ticks.ops > 0 || live.ticks.security > 0) loadAll(true);
  }, [live.ticks.ops, live.ticks.security]);

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIp.trim()) return;
    setAddingBlock(true);
    setError('');
    setNotice('');
    try {
      const added = await api.adminAddBlocklist({
        ip: newIp.trim(),
        reason: newReason.trim() || '异常高频访问封禁',
        ttlHours: newTtlHours,
        allowSelfIp: true
      });
      setBlocklist((prev) => [added, ...prev.filter((x) => x.ip !== added.ip)]);
      setActiveBlockCount((prev) => prev + (blocklist.some((x) => x.ip === added.ip && !x.expired) ? 0 : 1));
      setNewIp('');
      setNewReason('');
      const kicked = added.kickedConnections ?? 0;
      const selfTip = added.selfIpMatched ? '（前台官网/互传/App 已拦截；管理后台自动豁免，不受影响）' : '';
      setNotice(
        kicked > 0
          ? `已封禁 ${added.ip}，并立即踢断 ${kicked} 条在线连接${selfTip}`
          : `已封禁 ${added.ip}，全站前台与互传接口立即拦截${selfTip}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加封禁失败');
    } finally {
      setAddingBlock(false);
    }
  };

  const handlePruneExpiredBlock = async () => {
    setPruningBlock(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminPruneExpiredBlocklist();
      setNotice(`已清理 ${res.deleted} 条已过期封禁记录`);
      loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清理过期封禁记录失败');
    } finally {
      setPruningBlock(false);
    }
  };

  const handleCheckIp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkIpInput.trim()) return;
    setCheckingIp(true);
    setError('');
    try {
      const res = await api.adminCheckBlocklistIp(checkIpInput.trim());
      setCheckResult(res);
    } catch (err) {
      setCheckResult(null);
      setError(err instanceof Error ? err.message : '检测地址失败');
    } finally {
      setCheckingIp(false);
    }
  };

  const filteredHistory = alertHistory.filter((h) => {
    if (historyFilter === 'all') return true;
    const ch = h.channel === 'email' ? 'email' : 'webhook';
    return ch === historyFilter;
  });

  const toggleSelectHistoryId = (id: number) => {
    setSelectedHistoryIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleDeleteSingleHistory = async (id: number) => {
    setDeletingHistory(true);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteAlertHistoryItem(id);
      setAlertHistory((prev) => prev.filter((x) => x.id !== id));
      setSelectedHistoryIds((prev) => prev.filter((x) => x !== id));
      setNotice('已删除该条发送记录');
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除记录失败');
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleDeleteSelectedHistory = async () => {
    if (selectedHistoryIds.length === 0) return;
    if (!window.confirm(`确认删除已选中的 ${selectedHistoryIds.length} 条发送记录吗？`)) return;
    setDeletingHistory(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminDeleteAlertHistoryBatch({ ids: selectedHistoryIds });
      const removedSet = new Set(selectedHistoryIds);
      setAlertHistory((prev) => prev.filter((x) => !removedSet.has(x.id)));
      setSelectedHistoryIds([]);
      setNotice(`已批量删除 ${res.deleted} 条发送记录`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量删除记录失败');
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleClearHistoryChannel = async (channel: 'all' | 'email' | 'webhook') => {
    const label = channel === 'email' ? '全部邮箱发送记录' : channel === 'webhook' ? '全部群机器人记录' : '全部发送记录';
    if (!window.confirm(`确认一键清空${label}吗？此操作不可撤销。`)) return;
    setDeletingHistory(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminDeleteAlertHistoryBatch({ channel });
      if (channel === 'all') {
        setAlertHistory([]);
        setSelectedHistoryIds([]);
      } else {
        setAlertHistory((prev) =>
          prev.filter((x) => (channel === 'email' ? x.channel !== 'email' : x.channel === 'email'))
        );
        setSelectedHistoryIds([]);
      }
      setNotice(`已清空 ${res.deleted} 条记录`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清空记录失败');
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleRemoveBlock = async (id: number, ip: string) => {
    if (!window.confirm(`确认解除地址 ${ip} 的封禁限制吗？`)) return;
    setError('');
    setNotice('');
    try {
      await api.adminRemoveBlocklist(id);
      setBlocklist((prev) => prev.filter((x) => x.id !== id));
      setNotice(`已解除 ${ip} 的封禁限制`);
      loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解除封禁失败');
    }
  };

  const applyEmailPreset = (presetId: string) => {
    const p = EMAIL_PRESETS.find((x) => x.id === presetId);
    setAlertCfg((prev) => ({
      ...prev,
      smtpProvider: presetId,
      smtpHost: p && p.host ? p.host : prev.smtpHost || '',
      smtpPort: p ? p.port : prev.smtpPort || 465,
      smtpSecurity: p ? p.security : prev.smtpSecurity || 'ssl'
    }));
  };

  const buildEmailPayload = () => ({
    emailEnabled: Boolean(alertCfg.emailEnabled),
    smtpProvider: alertCfg.smtpProvider || '163',
    smtpHost: (alertCfg.smtpHost || '').trim(),
    smtpPort: Number(alertCfg.smtpPort || 465),
    smtpSecurity: alertCfg.smtpSecurity || 'ssl',
    smtpUsername: (alertCfg.smtpUsername || '').trim(),
    smtpPassword: emailPasswordDraft.trim() || undefined,
    emailFrom: (alertCfg.emailFrom || alertCfg.smtpUsername || '').trim(),
    emailTo: (alertCfg.emailTo || alertCfg.smtpUsername || '').trim(),
    notifyCrash: alertCfg.notifyCrash,
    notifyLoginFail: alertCfg.notifyLoginFail,
    notifyFeedback: alertCfg.notifyFeedback,
    notifyRelay: alertCfg.notifyRelay,
    notifyAdminLogin: Boolean(alertCfg.notifyAdminLogin),
    notifyHostWarn: Boolean(alertCfg.notifyHostWarn),
    notifyStartup: Boolean(alertCfg.notifyStartup),
    dailyReportEnabled: Boolean(alertCfg.dailyReportEnabled),
    dailyReportHour: Number(alertCfg.dailyReportHour ?? 21)
  });

  const handleSaveEmailAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmail(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.adminUpdateEmailAlertConfig(buildEmailPayload());
      setAlertCfg(saved);
      setEmailPasswordDraft('');
      setNotice('邮箱通知与定时状态日报配置已保存生效');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存邮箱配置失败');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleTestEmailAlert = async () => {
    setTestingEmail(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.adminUpdateEmailAlertConfig(buildEmailPayload());
      setAlertCfg(saved);
      setEmailPasswordDraft('');
      await api.adminTestEmailAlert();
      setNotice('测试邮件发送成功！请打开你的收件箱查收（如未见请顺带看一眼垃圾箱并设为白名单）');
      loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送测试邮件失败');
      loadAll(false);
    } finally {
      setTestingEmail(false);
    }
  };

  const handleSendStatusReportNow = async () => {
    setSendingReport(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.adminUpdateEmailAlertConfig(buildEmailPayload());
      setAlertCfg(saved);
      setEmailPasswordDraft('');
      const res = await api.adminSendStatusReportNow();
      setNotice(`服务器状态简报已发出（当前体检 ${res.healthScore} 分），请查收邮件`);
      loadAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送状态简报失败');
      loadAll(false);
    } finally {
      setSendingReport(false);
    }
  };

  const handleSaveAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAlert(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.adminUpdateAlertConfig(alertCfg);
      setAlertCfg(saved);
      setNotice('实时告警推送策略已保存生效');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存告警配置失败');
    } finally {
      setSavingAlert(false);
    }
  };

  const handleTestAlert = async () => {
    setTestingAlert(true);
    setError('');
    setNotice('');
    try {
      await api.adminUpdateAlertConfig(alertCfg);
      await api.adminTestAlert();
      setNotice('测试推送发送成功，请查收群机器人通知');
      loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试推送失败');
      loadAll(true);
    } finally {
      setTestingAlert(false);
    }
  };

  const handleSaveRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRet(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.adminUpdateRetention(retention);
      setRetention(saved);
      setNotice('数据自动清理保留策略已更新');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存保留策略失败');
    } finally {
      setSavingRet(false);
    }
  };

  const handlePruneNow = async () => {
    if (!window.confirm('确认按当前设定的保留天数立即清理历史过期运维日志吗？')) return;
    setPruning(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminPruneData();
      setRetention((prev) => ({ ...prev, lastPrunedAt: res.prunedAt }));
      setNotice(
        `清理完成：访客流水 ${res.usageDeleted} 条 · 审计 ${res.auditDeleted} 条 · 已解决崩溃 ${res.crashDeleted} 条 · 告警记录 ${res.alertDeleted} 条`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行清理失败');
    } finally {
      setPruning(false);
    }
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconShield size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">安全防护、实时告警与运维备份</h1>
            <p className="admin-hero-sub">
              一站管理异常来源地址封禁、飞书/钉钉/企业微信异常实时推送、历史日志保留策略与脱敏配置快照导出
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <a
            href="/api/v1/admin/maintenance/backup"
            className="btn btn-primary btn-sm"
            download
          >
            <IconDownload size={14} />
            <span>导出脱敏运维配置备份</span>
          </a>
        </div>
      </header>

      {error && <div role="alert" className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div role="status" aria-live="polite" className="notice-banner notice-banner-success">{notice}</div>}

      {/* Section 1: IP, CIDR & Device-ID Blocklist Protection */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">
              来源地址、网段与设备精准拦截（生效中 {activeBlockCount} 条 / 共 {blocklist.length} 条）
            </h2>
            <p className="admin-card-sub">
              支持单点 IP、CIDR 网段（如 123.6.49.0/24）与设备标识（如 device:设备ID，换 Wi-Fi/切 5G 仍拦截）；封禁即刻阻断全站访问并踢断在线连接，管理后台始终自动豁免防误锁
            </p>
          </div>
          {blocklist.some((b) => b.expired) && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={pruningBlock}
              onClick={() => void handlePruneExpiredBlock()}
            >
              {pruningBlock ? '清理中...' : '清理已过期记录'}
            </button>
          )}
        </div>

        <form
          onSubmit={(e) => void handleAddBlock(e)}
          style={{ display: 'grid', gap: 10, marginBlockEnd: 14 }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="field-group">
              <label htmlFor="bl-ip">要封禁的 IP、网段或设备标识</label>
              <input
                id="bl-ip"
                name="blockTarget"
                className="input mono"
                placeholder="IP / 123.6.49.0/24 / device:设备ID"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={newIp}
                onChange={(e) => setNewIp(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="bl-reason">封禁原因</label>
              <input
                id="bl-reason"
                name="blockReason"
                className="input"
                placeholder="例如：高频爬虫扫描 / 移动浮动网段封禁"
                value={newReason}
                onChange={(e) => setNewReason(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="bl-ttl">封禁时长</label>
              <select
                id="bl-ttl"
                name="blockTtlHours"
                className="input"
                value={newTtlHours}
                onChange={(e) => setNewTtlHours(Number(e.target.value))}
              >
                <option value={24}>24 小时</option>
                <option value={168}>7 天</option>
                <option value={720}>30 天</option>
                <option value={0}>永久封禁（直至手动解封）</option>
              </select>
            </div>
            <button type="submit" className="btn btn-danger btn-sm" disabled={addingBlock}>
              {addingBlock ? '添加中...' : '立即加入黑名单'}
            </button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
            管理后台（/admin 与后台 App）已自动豁免，直接封禁当前同网 IP 也不会锁死控制台，方便同 Wi-Fi 实测拦截效果。
          </div>
        </form>

        <form
          onSubmit={(e) => void handleCheckIp(e)}
          style={{
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--adm-surface-soft)',
            border: '1px solid var(--adm-border)',
            marginBlockEnd: 14
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>封禁命中自测</span>
          <input
            className="input mono"
            style={{ flex: '1 1 200px', minInlineSize: 180 }}
            placeholder="输入任意待测 IP（如 123.6.49.36），验证是否命中单点或网段规则"
            value={checkIpInput}
            onChange={(e) => setCheckIpInput(e.target.value)}
          />
          <button type="submit" className="btn btn-secondary btn-sm" disabled={checkingIp || !checkIpInput.trim()}>
            {checkingIp ? '检测中...' : '检测命中'}
          </button>
          {checkResult && (
            <span className={`badge ${checkResult.blocked ? 'badge-danger' : 'badge-success'}`}>
              {checkResult.blocked
                ? `已拦截 · 命中规则 ${checkResult.matchedRule?.ip || '黑名单'}`
                : `${checkResult.ip} 当前未受限（放行）`}
            </span>
          )}
        </form>

        <div tabIndex={0} role="region" aria-label="封禁地址列表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">封禁规则</th>
                <th scope="col">原因</th>
                <th scope="col">状态与拦截次数</th>
                <th scope="col">到期时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {blocklist.map((b) => (
                <tr key={b.id}>
                  <th data-label="封禁规则" className="mono">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>{b.ip}</span>
                      {(b.isDevice || b.ip.startsWith('device:')) && <span className="badge badge-danger">精准设备</span>}
                      {!(b.isDevice || b.ip.startsWith('device:')) && (b.isCidr || b.ip.includes('/')) && <span className="badge">网段</span>}
                    </div>
                  </th>
                  <td data-label="原因">{b.reason}</td>
                  <td data-label="状态与拦截次数" className="tabular">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className={`badge ${b.expired ? '' : 'badge-danger'}`}>
                        {b.expired ? '已过期' : '生效中'}
                      </span>
                      <strong>{b.hitCount}</strong> 次
                    </div>
                    {b.lastHitAt && (
                      <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                        最近 {formatLocalTime(b.lastHitAt).slice(5)}
                      </div>
                    )}
                  </td>
                  <td data-label="到期时间" className="mono" style={{ fontSize: 12 }}>
                    {b.expiresAt ? formatLocalTime(b.expiresAt) : '永久有效'}
                  </td>
                  <td data-label="操作">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleRemoveBlock(b.id, b.ip)}
                    >
                      <IconTrash size={13} />
                      <span>解除封禁</span>
                    </button>
                  </td>
                </tr>
              ))}
              {blocklist.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 22, color: 'var(--adm-ink-3)' }}>
                    当前无封禁规则；支持直接封禁单点 IP 或 /24 网段，也可在「访客大屏」或「实时在线设备」一键拉黑
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Native SMTP Email Alerts & Scheduled Status Report */}
      <section className="admin-card" aria-labelledby="email-alert-heading">
        <div className="admin-card-head">
          <div>
            <h2 id="email-alert-heading" className="admin-card-title">邮箱实时通知与定时状态日报</h2>
            <p className="admin-card-sub">
              使用 SSL/STARTTLS 加密通道（避开云服务器 25 端口限制）；授权码仅保存在你自己的服务端数据库且永不回显明文、绝不写入导出备份
            </p>
          </div>
          <span
            className={`badge ${
              alertCfg.lastEmailStatus === 'ok'
                ? 'badge-success'
                : alertCfg.lastEmailStatus === 'error'
                  ? 'badge-danger'
                  : ''
            }`}
          >
            {alertCfg.lastEmailStatus === 'ok'
              ? `发信正常 · ${formatLocalTime(alertCfg.lastEmailAt).slice(5, 16)}`
              : alertCfg.lastEmailStatus === 'error'
                ? '最近发信失败'
                : alertCfg.emailEnabled
                  ? '已启用（待验证）'
                  : '未启用'}
          </span>
        </div>

        {alertCfg.lastEmailStatus === 'error' && alertCfg.lastEmailError && (
          <div className="notice-banner notice-banner-danger" style={{ marginBlockEnd: 12 }}>
            最近一次邮件发送失败：{alertCfg.lastEmailError}
          </div>
        )}

        <form onSubmit={(e) => void handleSaveEmailAlert(e)} style={{ display: 'grid', gap: 14 }}>
          <label className="switch-row" style={{ cursor: 'pointer' }}>
            <div>
              <div style={{ fontWeight: 600 }}>启用邮箱告警与定时状态汇报</div>
              <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                紧急异常秒级发信（60 秒冷却防轰炸）+ 每日固定时间汇总主机、证书与运营状态
              </div>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={Boolean(alertCfg.emailEnabled)}
              onChange={(e) => setAlertCfg((p) => ({ ...p, emailEnabled: e.target.checked }))}
            />
          </label>

          {/* One-click SMTP provider presets */}
          <div style={{ display: 'grid', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--adm-ink-2)' }}>一键选择邮箱预设</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {EMAIL_PRESETS.map((preset) => {
                const active = (alertCfg.smtpProvider || '163') === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => applyEmailPreset(preset.id)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
              {EMAIL_PRESETS.find((p) => p.id === (alertCfg.smtpProvider || '163'))?.hint}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
            <div className="field-group">
              <label htmlFor="smtp-host">SMTP 服务器地址</label>
              <input
                id="smtp-host"
                name="smtpHost"
                type="text"
                className="input mono"
                placeholder="smtp.163.com"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={alertCfg.smtpHost || ''}
                onChange={(e) => setAlertCfg((p) => ({ ...p, smtpHost: e.target.value }))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="smtp-port">加密端口</label>
              <input
                id="smtp-port"
                name="smtpPort"
                type="text"
                inputMode="numeric"
                className="input mono"
                placeholder="465"
                value={String(alertCfg.smtpPort ?? 465)}
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/\D/g, ''));
                  setAlertCfg((p) => ({ ...p, smtpPort: Number.isFinite(n) && n > 0 ? n : 465 }));
                }}
              />
            </div>
            <div className="field-group">
              <label htmlFor="smtp-sec">加密协议</label>
              <select
                id="smtp-sec"
                name="smtpSecurity"
                className="input"
                value={alertCfg.smtpSecurity || 'ssl'}
                onChange={(e) => setAlertCfg((p) => ({ ...p, smtpSecurity: e.target.value }))}
              >
                <option value="ssl">SSL / TLS（推荐 · 465 端口）</option>
                <option value="starttls">STARTTLS（587 端口）</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
            <div className="field-group">
              <label htmlFor="smtp-user">发件邮箱地址</label>
              <input
                id="smtp-user"
                name="smtpUsername"
                type="email"
                className="input mono"
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="例如：yourname@163.com"
                value={alertCfg.smtpUsername || ''}
                onChange={(e) => {
                  const v = e.target.value;
                  setAlertCfg((p) => ({
                    ...p,
                    smtpUsername: v,
                    emailFrom: !p.emailFrom || p.emailFrom === p.smtpUsername ? v : p.emailFrom,
                    emailTo: !p.emailTo || p.emailTo === p.smtpUsername ? v : p.emailTo
                  }));
                }}
              />
            </div>
            <div className="field-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <label htmlFor="smtp-pass">
                  邮箱 16 位 SMTP 授权码{alertCfg.smtpPasswordSet ? '（已安全保存）' : ''}
                </label>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ minBlockSize: 22, padding: '0 6px', fontSize: 11.5 }}
                  aria-pressed={showEmailPass}
                  onClick={() => setShowEmailPass((v) => !v)}
                >
                  {showEmailPass ? '隐藏' : '显示'}
                </button>
              </div>
              <input
                id="smtp-pass"
                name="smtpPassword"
                type={showEmailPass ? 'text' : 'password'}
                className="input mono"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={alertCfg.smtpPasswordSet ? '已保存，留空则沿用原授权码' : '填写邮箱生成的 16 位授权码（非登录密码）'}
                value={emailPasswordDraft}
                onChange={(e) => setEmailPasswordDraft(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="email-to">收件邮箱（多个用逗号分隔，默认发给自己）</label>
              <input
                id="email-to"
                name="emailTo"
                type="text"
                className="input mono"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="例如：yourname@163.com"
                value={alertCfg.emailTo || ''}
                onChange={(e) => setAlertCfg((p) => ({ ...p, emailTo: e.target.value }))}
              />
            </div>
          </div>

          {/* Dual-Trigger Policy: Real-time events + Daily Scheduled Report */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
            {(
              [
                ['notifyCrash', '实时：客户端崩溃 / 诊断上报'],
                ['notifyFeedback', '实时：收到新用户反馈工单'],
                ['notifyLoginFail', '实时：密码输错 / 触发暴力限流'],
                ['notifyAdminLogin', '实时：管理后台新登录安全提醒'],
                ['notifyHostWarn', '巡检：磁盘/内存超标或证书快到期'],
                ['notifyStartup', '系统：服务端重启恢复上线通知']
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="switch-row" style={{ cursor: 'pointer', padding: '9px 12px' }}>
                <span style={{ fontSize: 13 }}>{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(alertCfg[field])}
                  onChange={(e) => setAlertCfg((p) => ({ ...p, [field]: e.target.checked }))}
                />
              </label>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '11px 14px',
              borderRadius: 10,
              background: 'var(--adm-surface-soft)',
              border: '1px solid var(--adm-border)'
            }}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(alertCfg.dailyReportEnabled)}
                onChange={(e) => setAlertCfg((p) => ({ ...p, dailyReportEnabled: e.target.checked }))}
              />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>每天定时发送《服务器运行状态日报》</div>
                <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                  汇总 CPU/内存/磁盘、HTTPS 证书倒计时、今日访客与下载、在线数、待办及零落盘校验
                  {alertCfg.lastDailyReportDate ? ` · 最近已发 ${alertCfg.lastDailyReportDate}` : ''}
                </div>
              </div>
            </label>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="daily-report-hour" style={{ fontSize: 12.5, color: 'var(--adm-ink-2)' }}>发送时间（北京时间）</label>
              <select
                id="daily-report-hour"
                className="input"
                style={{ minInlineSize: 112 }}
                value={alertCfg.dailyReportHour ?? 21}
                onChange={(e) => setAlertCfg((p) => ({ ...p, dailyReportHour: Number(e.target.value) }))}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    每天 {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingEmail}>
              {savingEmail ? '保存中...' : '保存邮箱配置'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={testingEmail || !(alertCfg.smtpUsername || '').trim()}
              onClick={() => void handleTestEmailAlert()}
            >
              {testingEmail ? '正在发送测试邮件...' : '保存并发送测试邮件'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={sendingReport || !(alertCfg.smtpUsername || '').trim()}
              onClick={() => void handleSendStatusReportNow()}
            >
              {sendingReport ? '正在汇总状态...' : '立即发送当前状态简报'}
            </button>
          </div>
        </form>
      </section>

      {/* Section 3: Real-Time Webhook Alert Push */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">实时异常通知机器人推送</h2>
            <p className="admin-card-sub">
              支持飞书、钉钉、企业微信或通用加密回调接口，出现异常第一时间推送到你的手机（自动拦截内网地址防越权）
            </p>
          </div>
          <IconBell size={18} />
        </div>

        <form onSubmit={(e) => void handleSaveAlert(e)} style={{ display: 'grid', gap: 14 }}>
          <label className="switch-row" style={{ cursor: 'pointer' }}>
            <div>
              <div style={{ fontWeight: 600 }}>启用实时异常推送</div>
              <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>同类事件内置 20 秒防刷屏冷却机制</div>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={alertCfg.enabled}
              onChange={(e) => setAlertCfg((p) => ({ ...p, enabled: e.target.checked }))}
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 220px) 1fr', gap: 12 }}>
            <div className="field-group">
              <label htmlFor="alert-provider">推送通道类型</label>
              <select
                id="alert-provider"
                className="input"
                value={alertCfg.provider}
                onChange={(e) => setAlertCfg((p) => ({ ...p, provider: e.target.value }))}
              >
                <option value="feishu">飞书群机器人</option>
                <option value="dingtalk">钉钉群机器人</option>
                <option value="wecom">企业微信群机器人</option>
                <option value="generic">通用回调接口</option>
              </select>
            </div>
            <div className="field-group">
              <label htmlFor="alert-url">群机器人回调地址（仅允许公网加密地址）</label>
              <input
                id="alert-url"
                type="url"
                className="input mono"
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                value={alertCfg.webhookUrl}
                onChange={(e) => setAlertCfg((p) => ({ ...p, webhookUrl: e.target.value }))}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
            {(
              [
                ['notifyCrash', '客户端崩溃 / 严重诊断上报'],
                ['notifyLoginFail', '管理后台错误密码 / 触发限流'],
                ['notifyFeedback', '收到用户提交的新反馈工单'],
                ['notifyRelay', '有设备开启跨网加密转发']
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="switch-row" style={{ cursor: 'pointer', padding: '9px 12px' }}>
                <span style={{ fontSize: 13 }}>{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(alertCfg[field])}
                  onChange={(e) => setAlertCfg((p) => ({ ...p, [field]: e.target.checked }))}
                />
              </label>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingAlert}>
              {savingAlert ? '保存中...' : '保存推送配置'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={testingAlert || !alertCfg.webhookUrl.trim()}
              onClick={() => void handleTestAlert()}
            >
              {testingAlert ? '发送测试中...' : '保存并发送一条测试通知'}
            </button>
          </div>
        </form>

        <div style={{ marginBlockStart: 20, paddingBlockStart: 16, borderBlockStart: '1px solid var(--adm-border)', display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13.5 }}>邮箱与告警发送记录（{filteredHistory.length} / {alertHistory.length}）</strong>
              <div className="admin-segmented" role="tablist" aria-label="按通道筛选发送记录">
                {(
                  [
                    ['all', `全部 (${alertHistory.length})`],
                    ['email', `邮箱 (${alertHistory.filter((x) => x.channel === 'email').length})`],
                    ['webhook', `机器人 (${alertHistory.filter((x) => x.channel !== 'email').length})`]
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    className="admin-segmented-btn"
                    aria-selected={historyFilter === key}
                    onClick={() => {
                      setHistoryFilter(key);
                      setSelectedHistoryIds([]);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredHistory.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={deletingHistory}
                  onClick={() => {
                    const allIds = filteredHistory.map((h) => h.id);
                    const allSelected = allIds.every((id) => selectedHistoryIds.includes(id));
                    setSelectedHistoryIds(allSelected ? [] : allIds);
                  }}
                >
                  {filteredHistory.every((h) => selectedHistoryIds.includes(h.id)) ? '取消全选' : '全选当前'}
                </button>
                {selectedHistoryIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={deletingHistory}
                    onClick={() => void handleDeleteSelectedHistory()}
                  >
                    <IconTrash size={13} />
                    <span>删除所选 ({selectedHistoryIds.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={deletingHistory}
                  onClick={() => void handleClearHistoryChannel(historyFilter)}
                >
                  {historyFilter === 'email' ? '清空邮箱记录' : historyFilter === 'webhook' ? '清空机器人记录' : '一键清空全部'}
                </button>
              </div>
            )}
          </div>

          {filteredHistory.length === 0 ? (
            <div className="admin-empty-state" style={{ padding: '20px 14px' }}>
              当前筛选下暂无发送记录
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 6, maxBlockSize: 380, overflowY: 'auto', paddingInlineEnd: 2 }}>
              {filteredHistory.map((h) => {
                const checked = selectedHistoryIds.includes(h.id);
                return (
                  <div
                    key={h.id}
                    className="admin-spark-row"
                    style={{
                      alignItems: 'center',
                      borderColor: checked ? 'var(--adm-accent, #18181b)' : undefined
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minInlineSize: 0, flex: 1 }}>
                      <input
                        type="checkbox"
                        aria-label={`选择记录 ${h.title}`}
                        checked={checked}
                        onChange={() => toggleSelectHistoryId(h.id)}
                        style={{ marginBlockStart: 3, flexShrink: 0, cursor: 'pointer' }}
                      />
                      <div style={{ minInlineSize: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${h.status === 'sent' ? 'badge-success' : 'badge-danger'}`}>
                            {h.status === 'sent' ? '发送成功' : '发送失败'}
                          </span>
                          <span className="badge">{h.channel === 'email' ? '邮箱' : '机器人'}</span>
                          <span className="badge">{ALERT_EVENT_LABEL[h.eventType] || h.eventType}</span>
                          <strong style={{ fontSize: 13 }}>{h.title}</strong>
                        </div>
                        {h.content && (
                          <div style={{ fontSize: 12, color: 'var(--adm-ink-3)', marginBlockStart: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {h.content}
                          </div>
                        )}
                        {h.errorMsg && <div style={{ fontSize: 12, color: 'var(--danger)', marginBlockStart: 2 }}>{h.errorMsg}</div>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                        {formatLocalTime(h.createdAt).slice(5)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ minBlockSize: 28, padding: '0 8px', color: 'var(--danger)' }}
                        disabled={deletingHistory}
                        aria-label={`删除记录 ${h.title}`}
                        onClick={() => void handleDeleteSingleHistory(h.id)}
                      >
                        <IconTrash size={13} />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Data Retention & Sanitized Backup */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">历史运维日志自动清理与脱敏备份</h2>
            <p className="admin-card-sub">
              定期回收过期访问流水与已关闭日志，确保数据库体积长期轻盈；备份文件实时流式导出，服务端零暂存且绝不包含管理员密码
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSaveRetention(e)} style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
            <div className="field-group">
              <label htmlFor="ret-usage">访客流水保留（天）</label>
              <input
                id="ret-usage"
                type="number"
                min={7}
                max={365}
                className="input tabular"
                value={retention.usageDays}
                onChange={(e) => setRetention((p) => ({ ...p, usageDays: Number(e.target.value) }))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="ret-audit">安全审计保留（天）</label>
              <input
                id="ret-audit"
                type="number"
                min={7}
                max={365}
                className="input tabular"
                value={retention.auditDays}
                onChange={(e) => setRetention((p) => ({ ...p, auditDays: Number(e.target.value) }))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="ret-crash">已解决诊断保留（天）</label>
              <input
                id="ret-crash"
                type="number"
                min={7}
                max={365}
                className="input tabular"
                value={retention.crashDays}
                onChange={(e) => setRetention((p) => ({ ...p, crashDays: Number(e.target.value) }))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="ret-alert">告警历史保留（天）</label>
              <input
                id="ret-alert"
                type="number"
                min={7}
                max={365}
                className="input tabular"
                value={retention.alertDays}
                onChange={(e) => setRetention((p) => ({ ...p, alertDays: Number(e.target.value) }))}
              />
            </div>
          </div>

          <label className="switch-row" style={{ cursor: 'pointer' }}>
            <div>
              <div style={{ fontWeight: 600 }}>开启后台定时自动回收</div>
              <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                {retention.lastPrunedAt
                  ? `上次自动/手动清理时间：${formatLocalTime(retention.lastPrunedAt)}`
                  : '每 6 小时检查一次并自动清理超出保留周期的旧记录'}
              </div>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={retention.autoEnabled}
              onChange={(e) => setRetention((p) => ({ ...p, autoEnabled: e.target.checked }))}
            />
          </label>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingRet}>
              {savingRet ? '保存中...' : '保存保留策略'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={pruning}
              onClick={() => void handlePruneNow()}
            >
              {pruning ? '清理中...' : '立即清理过期记录'}
            </button>
            <a href="/api/v1/admin/maintenance/backup" className="btn btn-secondary btn-sm" download>
              <IconDownload size={14} />
              <span>下载脱敏配置备份文件</span>
            </a>
          </div>
        </form>
      </section>
    </div>
  );
}
