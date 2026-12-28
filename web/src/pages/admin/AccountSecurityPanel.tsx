import { useState } from 'react';
import { api } from '../../api/client';
import { IconLock } from '../../components/Icons';

interface AccountSecurityPanelProps {
  currentUsername: string;
  onUsernameUpdated: (nextUsername: string) => void;
}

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
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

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
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新账号与密码失败');
    } finally {
      setBusy(false);
    }
  };

  const inputType = showPasswords ? 'text' : 'password';

  return (
    <div className="admin-stack" style={{ maxInlineSize: 720 }}>
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconLock size={20} />
          </span>
          <div>
            <h1 className="admin-hero-title">管理员账号与安全设置</h1>
            <p className="admin-hero-sub">
              支持自助修改后台登录账号与强密码，保存后自动吊销全部旧会话并写入审计日志
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">当前账号：{currentUsername}</span>
        </div>
      </header>

      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">修改登录凭证</h2>
            <p className="admin-card-sub">建议使用 12 位以上字母、数字与符号组合密码，定期更换以保障控制台安全</p>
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
            <label htmlFor="sec-new-user">新登录账号（3~32 位字母、数字、点或下划线）</label>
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
                placeholder="建议使用字母 + 数字 + 符号组合"
              />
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

        {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
        {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      </section>
    </div>
  );
}
