import { useState } from 'react';
import { api } from '../../api/client';
import { IconLock, IconShield } from '../../components/Icons';

interface AdminLoginPageProps {
  onSuccess: (username: string) => void;
}

export function AdminLoginPage({ onSuccess }: AdminLoginPageProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.adminLogin(username, password);
      onSuccess(res.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请核对账号或密码');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="admin-login-stage">
      <div className="admin-login-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span className="admin-hero-icon">
            <IconLock size={20} />
          </span>
          <div>
            <h1 style={{ fontSize: 21, lineHeight: 1.25 }}>流匣运营管理后台</h1>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
              访客数据洞察、版本灰度发布、智能日志与云控管理
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 16 }}>
          <div className="field">
            <label htmlFor="admin-username">管理员账号</label>
            <input
              id="admin-username"
              className="input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="admin-password">管理员密码</label>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={showPwd}
                style={{ minBlockSize: 24, padding: '0 6px', fontSize: 12 }}
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? '隐藏明文' : '显示明文'}
              </button>
            </div>
            <input
              id="admin-password"
              type={showPwd ? 'text' : 'password'}
              className="input"
              autoComplete="current-password"
              placeholder="请输入管理员登录密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {error && <div className="notice-banner notice-banner-danger">{error}</div>}

          <button type="submit" className="btn btn-primary" style={{ minBlockSize: 44 }} disabled={loading}>
            {loading ? '正在校验身份...' : '进入控制台'}
          </button>
        </form>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            paddingTop: 14,
            borderBlockStart: '1px solid rgba(17, 18, 21, 0.07)',
            fontSize: 12,
            color: 'var(--ink-tertiary)'
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <IconShield size={15} />
            <span>管理会话全程加密保护并写入审计日志</span>
          </span>
          <a href="/" style={{ color: 'var(--ink-secondary)', textDecoration: 'underline', textUnderlineOffset: 3 }}>
            返回流匣官网
          </a>
        </div>
      </div>
    </main>
  );
}
