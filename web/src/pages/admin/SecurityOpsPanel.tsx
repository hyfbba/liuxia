import { useEffect, useState } from 'react';
import {
  api,
  formatLocalTime,
  type AlertConfigInfo,
  type AlertHistoryInfo,
  type BlockedIpInfo,
  type RetentionSettingsInfo
} from '../../api/client';
import { IconBell, IconDownload, IconShield, IconTrash } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';

const ALERT_EVENT_LABEL: Record<string, string> = {
  test: '通道测试',
  crash: '崩溃异常',
  login_fail: '登录告警',
  feedback: '用户反馈',
  relay: '跨网中继'
};

export function SecurityOpsPanel() {
  const live = useAdminLive();
  const [blocklist, setBlocklist] = useState<BlockedIpInfo[]>([]);
  const [newIp, setNewIp] = useState('');
  const [newReason, setNewReason] = useState('');
  const [newTtlHours, setNewTtlHours] = useState(24);
  const [addingBlock, setAddingBlock] = useState(false);

  const [alertCfg, setAlertCfg] = useState<AlertConfigInfo>({
    enabled: false,
    provider: 'feishu',
    webhookUrl: '',
    notifyCrash: true,
    notifyLoginFail: true,
    notifyFeedback: true,
    notifyRelay: false
  });
  const [alertHistory, setAlertHistory] = useState<AlertHistoryInfo[]>([]);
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
      api.adminListAlertHistory(30),
      api.adminGetRetention()
    ]).then(([blRes, cfgRes, histRes, retRes]) => {
      if (blRes.status === 'fulfilled') setBlocklist(blRes.value.items || []);
      if (cfgRes.status === 'fulfilled' && !silent) setAlertCfg(cfgRes.value);
      if (histRes.status === 'fulfilled') setAlertHistory(histRes.value.items || []);
      if (retRes.status === 'fulfilled' && !silent) setRetention(retRes.value);
    });
  };

  useEffect(() => {
    loadAll(false);
  }, []);

  useEffect(() => {
    if (live.ticks.ops > 0) loadAll(true);
  }, [live.ticks.ops]);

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
        ttlHours: newTtlHours
      });
      setBlocklist((prev) => [added, ...prev.filter((x) => x.ip !== added.ip)]);
      setNewIp('');
      setNewReason('');
      setNotice(`已封禁来源地址 ${added.ip}，公开接口与信令访问将立即被拦截`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加封禁失败');
    } finally {
      setAddingBlock(false);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : '解除封禁失败');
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

      {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}

      {/* Section 1: IP Blocklist Protection */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">来源地址黑名单拦截（当前生效 {blocklist.length} 条）</h2>
            <p className="admin-card-sub">
              封禁后立即生效于公开接口与互传信令，系统自动保护您当前管理端地址防止误锁
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleAddBlock(e)}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, alignItems: 'end', marginBlockEnd: 16 }}
        >
          <div className="field-group">
            <label htmlFor="bl-ip">要封禁的网络地址</label>
            <input
              id="bl-ip"
              className="input mono"
              placeholder="例如：203.0.113.88"
              required
              value={newIp}
              onChange={(e) => setNewIp(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label htmlFor="bl-reason">封禁原因</label>
            <input
              id="bl-reason"
              className="input"
              placeholder="例如：高频爬虫扫描 / 恶意刷接口"
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label htmlFor="bl-ttl">封禁时长</label>
            <select
              id="bl-ttl"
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
        </form>

        <div tabIndex={0} role="region" aria-label="封禁地址列表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">封禁地址</th>
                <th scope="col">原因</th>
                <th scope="col">已拦截次数</th>
                <th scope="col">到期时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {blocklist.map((b) => (
                <tr key={b.id}>
                  <th data-label="封禁地址" className="mono">{b.ip}</th>
                  <td data-label="原因">{b.reason}</td>
                  <td data-label="已拦截次数" className="tabular">
                    <strong>{b.hitCount}</strong> 次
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
                    当前无封禁地址；可在「访客大屏」或「实时在线设备」中一键拉黑异常来源
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Real-Time Webhook Alert Push */}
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

        {alertHistory.length > 0 && (
          <div style={{ marginBlockStart: 18, paddingBlockStart: 14, borderBlockStart: '1px solid var(--adm-border)', display: 'grid', gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>最近告警发送记录（{alertHistory.length}）</strong>
            <div style={{ display: 'grid', gap: 6 }}>
              {alertHistory.slice(0, 8).map((h) => (
                <div key={h.id} className="admin-spark-row">
                  <div style={{ minInlineSize: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className={`badge ${h.status === 'sent' ? 'badge-success' : 'badge-danger'}`}>
                        {h.status === 'sent' ? '发送成功' : '发送失败'}
                      </span>
                      <span className="badge">{ALERT_EVENT_LABEL[h.eventType] || h.eventType}</span>
                      <strong style={{ fontSize: 13 }}>{h.title}</strong>
                    </div>
                    {h.errorMsg && <div style={{ fontSize: 12, color: 'var(--danger)', marginBlockStart: 2 }}>{h.errorMsg}</div>}
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', flexShrink: 0 }}>
                    {formatLocalTime(h.createdAt).slice(5)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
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
