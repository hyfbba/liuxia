import { useState } from 'react';
import { api } from '../../api/client';
import { IconLock } from '../../components/Icons';

interface AdminLoginPageProps {
  onSuccess: (username: string) => void;
}

export function AdminLoginPage({ onSuccess }: AdminLoginPageProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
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
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="band" style={{ paddingBlock: '64px 96px' }}>
      <div className="container" style={{ maxInlineSize: 420 }}>
        <div className="panel" style={{ padding: 32 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBlockEnd: 8 }}>
            <span className="icon-tile">
              <IconLock size={20} />
            </span>
            <div>
              <h1 style={{ fontSize: 22 }}>流匣管理与发布后台</h1>
              <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
                仅用于版本灰度发布、资源下发、云控策略与流控观测
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 16, marginBlockStart: 22 }}>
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
              <label htmlFor="admin-password">管理员密码</label>
              <input
                id="admin-password"
                type="password"
                className="input"
                autoComplete="current-password"
                placeholder="请输入服务器配置的管理员口令"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            {error && <div className="badge badge-danger" style={{ padding: '8px 12px' }}>{error}</div>}

            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? '正在验证...' : '登录管理后台'}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
