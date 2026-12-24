import { useEffect, useRef, useState } from 'react';
import { api, type DashboardData } from '../../api/client';
import { formatBytes } from '../../protocol/filename';

export function DashboardPanel() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [maxSessions, setMaxSessions] = useState(64);
  const [maxRateMB, setMaxRateMB] = useState(8);
  const [idleSec, setIdleSec] = useState(60);
  const [savedTip, setSavedTip] = useState('');
  const [error, setError] = useState('');
  const formInitializedRef = useRef(false);

  const load = (syncForm = false) => {
    api
      .adminDashboard()
      .then((d) => {
        setData(d);
        if (syncForm || !formInitializedRef.current) {
          formInitializedRef.current = true;
          setMaxSessions(d.relay.maxConcurrentSessions);
          setMaxRateMB(Math.max(1, Math.round(d.relay.maxBytesPerSec / (1024 * 1024))));
          setIdleSec(d.relay.idleTimeoutSec);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : '读取运行数据失败'));
  };

  useEffect(() => {
    load(true);
    const timer = window.setInterval(() => load(false), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedTip('');
    setError('');
    try {
      await api.adminUpdateRelaySettings({
        maxConcurrentSessions: maxSessions,
        maxBytesPerSec: maxRateMB * 1024 * 1024,
        idleTimeoutSec: idleSec
      });
      setSavedTip('流控配置已实时热更新，无需重启服务器');
      load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 24 }}>运行概览与零落盘流控</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            实时监控信令在线状态、纯内存流式转发速率与下载量
          </p>
        </div>
        <span className="badge badge-success" style={{ padding: '7px 14px', fontSize: 13 }}>
          服务器用户文件落盘量：{data?.relay.storedUserBytes ?? 0} 字节
        </span>
      </div>

      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">在线信令设备</div>
          <div className="metric-value">{data?.signaling.onlinePeers ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">活跃流式转发会话</div>
          <div className="metric-value">{data?.relay.activeSessions ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">实时流式转发速率</div>
          <div className="metric-value">{formatBytes(data?.relay.currentBytesPerSec ?? 0)}/秒</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">累计转发流量（不落盘）</div>
          <div className="metric-value">{formatBytes(data?.relay.totalForwardedBytes ?? 0)}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">安装包累计下载</div>
          <div className="metric-value">{data?.totalDownloads ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">自愿上报诊断数</div>
          <div className="metric-value">{data?.crashCount ?? 0}</div>
        </div>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 18, marginBlockEnd: 14 }}>纯内存流式转发保护策略（热生效）</h2>
        <form
          onSubmit={handleSaveSettings}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, alignItems: 'end' }}
        >
          <div className="field">
            <label htmlFor="cfg-max-sess">最大并发流式会话数</label>
            <input
              id="cfg-max-sess"
              type="number"
              min={1}
              max={2048}
              className="input"
              value={maxSessions}
              onChange={(e) => setMaxSessions(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label htmlFor="cfg-max-rate">单会话速率上限（MB/秒）</label>
            <input
              id="cfg-max-rate"
              type="number"
              min={1}
              max={500}
              className="input"
              value={maxRateMB}
              onChange={(e) => setMaxRateMB(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label htmlFor="cfg-idle">空闲自动断连超时（秒）</label>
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
          <button type="submit" className="btn btn-primary">
            保存并热更新
          </button>
        </form>

        {savedTip && (
          <div className="badge badge-success" style={{ marginBlockStart: 12, padding: '6px 12px' }}>
            {savedTip}
          </div>
        )}
        {error && (
          <div className="badge badge-danger" style={{ marginBlockStart: 12, padding: '6px 12px' }}>
            {error}
          </div>
        )}
      </section>
    </div>
  );
}
