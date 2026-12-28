import { useEffect, useMemo, useState } from 'react';
import { api, formatLocalTime, type AdminSessionSummary, type AuditLogInfo } from '../../api/client';
import { IconLock, IconShield } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';

interface AccountSecurityPanelProps {
  currentUsername: string;
  onUsernameUpdated: (nextUsername: string) => void;
}

function evalPasswordStrength(pwd: string): { score: number; label: string; color: string } {
  if (!pwd) return { score: 0, label: '未输入', color: 'var(--adm-tile)' };
  let pts = 0;
  if (pwd.length >= 8) pts++;
  if (pwd.length >= 12) pts++;
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) pts++;
  if (/\d/.test(pwd)) pts++;
  if (/[^a-zA-Z0-9]/.test(pwd)) pts++;
  if (pts <= 1) return { score: 1, label: '较弱（建议加长并混合字符）', color: '#b91c1c' };
  if (pts === 2) return { score: 2, label: '一般（建议增加数字或符号）', color: '#b08948' };
  if (pts === 3 || pts === 4) return { score: 3, label: '良好（满足安全要求）', color: '#4a7c6f' };
  return { score: 4, label: '极强（企业级高强度口令）', color: '#2d6a4f' };
}

const SEC_AUDIT_LABELS: Record<string, string> = {
  'admin.login': '管理员登录成功',
  'admin.logout': '主动退出登录',
  'admin.credentials.update': '修改账号或密码',
  'admin.sessions.revoke_others': '下线其他设备会话'
};

export function AccountSecurityPanel({
  currentUsername,
  onUsernameUpdated
}: AccountSecurityPanelProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState(currentUsername);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const live = useAdminLive();
  const [sessionInfo, setSessionInfo] = useState<AdminSessionSummary | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [secLogs, setSecLogs] = useState<AuditLogInfo[]>([]);

  const loadSecurityState = (silent = false) => {
    if (!silent) setSessionsLoading(true);
    Promise.allSettled([api.adminSessions(), api.adminListAuditLogs()])
      .then(([sRes, lRes]) => {
        if (sRes.status === 'fulfilled') setSessionInfo(sRes.value);
        if (lRes.status === 'fulfilled') {
          const list = (lRes.value.logs || []).filter((l) => l.action.startsWith('admin.')).slice(0, 10);
          setSecLogs(list);
        }
      })
      .finally(() => {
        if (!silent) setSessionsLoading(false);
      });
  };

  useEffect(() => {
    loadSecurityState(false);
  }, [currentUsername]);

  useEffect(() => {
    if (live.ticks.security === 0) return;
    loadSecurityState(true);
  }, [live.ticks.security]);

  const strength = useMemo(() => evalPasswordStrength(newPassword), [newPassword]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!currentPassword) {
      setError('请先输入当前登录密码以验证身份');
      return;
    }
    if (newPassword && newPassword.length < 8) {
      setError('新密码长度至少需要 8 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (newUsername.trim() === currentUsername && !newPassword) {
      setError('请修改登录账号或填写新密码后再提交');
      return;
    }

    setBusy(true);
    try {
      const res = await api.adminUpdateCredentials({
        currentPassword,
        newUsername: newUsername.trim(),
        newPassword
      });
      onUsernameUpdated(res.username);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice(`账号与密码已安全更新（当前登录账号：${res.username}），旧登录凭证已自动失效`);
      loadSecurityState();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新账号与密码失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    if (!window.confirm('确认立即吊销除当前浏览器外的全部其他设备管理员会话吗？')) return;
    setRevoking(true);
    setError('');
    setNotice('');
    try {
      const res = await api.adminRevokeOtherSessions();
      setNotice(`已成功吊销其他所有设备的登录会话（安全凭证已升级至第 ${res.tokenVersion} 代）`);
      loadSecurityState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '吊销其他会话失败');
    } finally {
      setRevoking(false);
    }
  };

  const inputType = showPasswords ? 'text' : 'password';

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconLock size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">管理员账号与会话安全中心</h1>
            <p className="admin-hero-sub">
              自助修改登录账号与强口令，实时查看活跃设备会话、一键踢出其他登录端并审计登录历史
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">当前账号：{currentUsername}</span>
          {sessionInfo && (
            <span className="admin-card-pill">安全凭证 第 {sessionInfo.tokenVersion} 代</span>
          )}
        </div>
      </header>

      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      {/* Full-Width 2-Column Enterprise Security Grid */}
      <div className="admin-workbench-grid">
        {/* Left: Credentials & Password Strength Meter */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">修改登录账号与密码</h2>
              <p className="admin-card-sub">保存后将立即签发新凭证并自动吊销其他设备的旧会话</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 16 }}>
            <div className="field">
              <label htmlFor="sec-cur-pass">当前登录密码 *</label>
              <input
                id="sec-cur-pass"
                type={inputType}
                className="input"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="输入当前的管理员登录密码"
                required
              />
            </div>

            <div className="field">
              <label htmlFor="sec-new-user">新登录账号（3~32 位字母、数字、点、下划线或短横线）</label>
              <input
                id="sec-new-user"
                type="text"
                className="input"
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                required
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              <div className="field">
                <label htmlFor="sec-new-pass">新密码（至少 8 位，留空则仅改账号）</label>
                <input
                  id="sec-new-pass"
                  type={inputType}
                  className="input"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="建议使用 12 位以上字母 + 数字 + 符号"
                />
                {newPassword && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    <div className="admin-strength-bar" aria-label="密码强度指示条">
                      {[1, 2, 3, 4].map((seg) => (
                        <span
                          key={seg}
                          className="admin-strength-seg"
                          style={{
                            background: seg <= strength.score ? strength.color : undefined
                          }}
                        />
                      ))}
                    </div>
                    <span style={{ fontSize: 11.5, color: strength.color, fontWeight: 500 }}>
                      强度评估：{strength.label}
                    </span>
                  </div>
                )}
              </div>

              <div className="field">
                <label htmlFor="sec-confirm-pass">再次确认新密码</label>
                <input
                  id="sec-confirm-pass"
                  type={inputType}
                  className="input"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入上方新密码"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-pressed={showPasswords}
                onClick={() => setShowPasswords((v) => !v)}
              >
                {showPasswords ? '隐藏密码明文' : '显示密码明文'}
              </button>

              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '正在安全保存...' : '保存新账号与密码'}
              </button>
            </div>
          </form>
        </section>

        {/* Right: Active Sessions & One-Click Revoke Others */}
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">活跃登录会话管控</h2>
              <p className="admin-card-sub">
                最近登录：{formatLocalTime(sessionInfo?.lastLoginAt)}
              </p>
            </div>
            <span className="admin-card-pill admin-card-pill-celadon">
              {sessionsLoading ? '正在读取会话...' : `在线 ${sessionInfo?.activeCount ?? 0} 个会话`}
            </span>
          </div>

          <div
            style={{
              padding: '13px 15px',
              borderRadius: 10,
              background: 'var(--adm-surface-soft)',
              border: '1px solid var(--adm-border)',
              display: 'grid',
              gap: 10
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 600 }}>
              <IconShield size={16} />
              <span>全局安全凭证版本保护（防跨站窃取与服务端签名校验）</span>
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--adm-ink-2)', lineHeight: 1.6 }}>
              若曾在公共电脑登录后台，点击下方按钮可立即升级服务端凭证代次，让其他所有设备的登录态瞬间失效（本机保持登录）。
            </p>
            <div>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={revoking}
                onClick={() => void handleRevokeOthers()}
              >
                {revoking ? '正在吊销...' : '一键下线其他所有设备会话'}
              </button>
            </div>
          </div>

          <div className="admin-feed-list">
            {sessionsLoading && !sessionInfo ? (
              <div className="admin-empty-state" style={{ padding: 18 }}>
                正在读取当前活跃会话...
              </div>
            ) : (
              (sessionInfo?.sessions || []).map((s) => {
                const isCurrent = Boolean(sessionInfo?.currentSessionId && s.id === sessionInfo.currentSessionId);
                return (
                  <div key={s.id} className="admin-channel-row">
                    <div style={{ display: 'grid', gap: 2 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                          会话 #{s.id} · {s.ip}
                        </span>
                        {isCurrent && <span className="badge badge-accent">当前浏览器</span>}
                      </div>
                      <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                        最近活跃：{formatLocalTime(s.lastSeenAt)}
                      </span>
                    </div>
                    <span className="badge badge-success">有效</span>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Recent Admin Security & Login Audit Table */}
      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <div>
            <h2 className="admin-card-title">最近账号与安全审计记录（{secLogs.length}）</h2>
            <p className="admin-card-sub">自动追踪所有后台登录、退出、改密与会话吊销事件</p>
          </div>
        </div>
        <div tabIndex={0} role="region" aria-label="安全登录审计表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">发生时间</th>
                <th scope="col">操作账号</th>
                <th scope="col">安全事件</th>
                <th scope="col">来源地址</th>
              </tr>
            </thead>
            <tbody>
              {secLogs.map((l) => (
                <tr key={l.id}>
                  <th className="mono" style={{ fontSize: 12 }}>{formatLocalTime(l.createdAt)}</th>
                  <td data-label="操作账号" style={{ fontWeight: 500 }}>{l.adminUser}</td>
                  <td data-label="安全事件">
                    <span className={`badge ${l.action === 'admin.login' ? 'badge-success' : 'badge-warning'}`}>
                      {SEC_AUDIT_LABELS[l.action] || l.action}
                    </span>
                  </td>
                  <td data-label="来源地址" className="mono" style={{ fontSize: 12 }}>{l.ip}</td>
                </tr>
              ))}
              {secLogs.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 24 }}>
                    暂无登录与安全审计记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
