import { useEffect, useRef, useState } from 'react';
import { api, type DashboardData } from '../../api/client';
import { formatBytes } from '../../protocol/filename';

function formatUptime(sec: number): string {
  if (!sec || sec < 60) return `${sec || 0} 秒`;
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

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

  const sys = data?.system;
  const totalDisk = Math.max(
    1,
    (sys?.diskReleasesBytes ?? 0) + (sys?.diskResourcesBytes ?? 0) + (sys?.diskDbBytes ?? 0)
  );

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 24 }}>运行概览、在线设备与系统监控</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            每 5 秒自动刷新信令在线状态、用户规模、内存与存储占用、以及纯内存零落盘转发速率
          </p>
        </div>
        <span className="badge badge-success" style={{ padding: '7px 14px', fontSize: 13 }}>
          服务器用户文件落盘量：{data?.relay.storedUserBytes ?? 0} 字节
        </span>
      </div>

      {/* Primary KPI Grid */}
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">累计使用用户（UV）</div>
          <div className="metric-value" style={{ color: 'var(--accent)' }}>
            {data?.analytics?.totalUniqueUsers ?? 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">今日活跃用户（DAU）</div>
          <div className="metric-value" style={{ color: 'var(--success)' }}>
            {data?.analytics?.todayUniqueUsers ?? 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">当前在线信令设备</div>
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
          <div className="metric-label">安装包累计下载</div>
          <div className="metric-value">{data?.totalDownloads ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">待处理诊断问题</div>
          <div
            className="metric-value"
            style={{ color: (data?.diagnostics?.openCount ?? 0) > 0 ? 'var(--danger)' : 'var(--success)' }}
          >
            {data?.diagnostics?.openCount ?? data?.crashCount ?? 0}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">生效中全局公告</div>
          <div className="metric-value">{data?.activeAnnouncements ?? 0}</div>
        </div>
      </div>

      {/* System Runtime & Disk Health Visual Card */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 17 }}>服务端运行健康与空间占用</h2>
          <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            {sys?.goVersion || 'Go Runtime'} · 连续运行 {formatUptime(sys?.uptimeSec ?? 0)}
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
          <div style={{ padding: 12, borderRadius: 14, background: 'var(--surface-tile)' }}>
            <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>活跃协程（Goroutines）</div>
            <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginBlockStart: 4 }}>
              {sys?.goroutines ?? 0}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 14, background: 'var(--surface-tile)' }}>
            <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>进程内存堆占用</div>
            <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginBlockStart: 4 }}>
              {formatBytes(sys?.heapAllocBytes ?? 0)}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 14, background: 'var(--surface-tile)' }}>
            <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>APK 安装包仓储占用</div>
            <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginBlockStart: 4 }}>
              {formatBytes(sys?.diskReleasesBytes ?? 0)}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 14, background: 'var(--surface-tile)' }}>
            <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>资源包与数据库体积</div>
            <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginBlockStart: 4 }}>
              {formatBytes((sys?.diskResourcesBytes ?? 0) + (sys?.diskDbBytes ?? 0))}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-tertiary)' }}>
            <span>服务器存储构成（全部为官方版本包、资源包与元数据库，用户传输文件 0 字节）</span>
            <span className="mono">{formatBytes(totalDisk)}</span>
          </div>
          <div style={{ display: 'flex', blockSize: 8, borderRadius: 999, overflow: 'hidden', background: 'var(--surface-secondary)' }}>
            <div style={{ width: `${((sys?.diskReleasesBytes ?? 0) / totalDisk) * 100}%`, background: '#007aff' }} />
            <div style={{ width: `${((sys?.diskResourcesBytes ?? 0) / totalDisk) * 100}%`, background: '#10b981' }} />
            <div style={{ width: `${((sys?.diskDbBytes ?? 0) / totalDisk) * 100}%`, background: '#f59e0b' }} />
          </div>
        </div>
      </section>

      {/* Live Connected Signaling Peers Table */}
      <section className="panel" style={{ display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ fontSize: 17 }}>当前在线设备实时监视（{data?.livePeers?.length ?? 0}）</h2>
          <span className="badge badge-accent">
            同网房间数：{data?.signaling.activeLanRooms ?? 0} · 已配对会话：{data?.signaling.pairedSessions ?? 0}
          </span>
        </div>
        <div tabIndex={0} role="region" aria-label="当前在线设备表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>终端类型</th>
                <th>局域网分组标签</th>
                <th>在线时长</th>
                <th>连接状态</th>
              </tr>
            </thead>
            <tbody>
              {(data?.livePeers || []).map((peer) => (
                <tr key={peer.peerId}>
                  <th>{peer.name}</th>
                  <td data-label="终端类型">
                    {peer.deviceType === 'android' ? '安卓 App' : peer.deviceType === 'mobile' ? '手机网页' : '电脑网页'}
                  </td>
                  <td data-label="局域网分组标签" className="mono">
                    LAN-{peer.lanRoomTag}
                  </td>
                  <td data-label="在线时长">{formatUptime(peer.connectedSec)}</td>
                  <td data-label="连接状态">
                    <span className={`badge ${peer.paired ? 'badge-success' : 'badge-accent'}`}>
                      {peer.paired ? '已建立加密互传' : '在线待配对'}
                    </span>
                  </td>
                </tr>
              ))}
              {(data?.livePeers || []).length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 22 }}>
                    当前暂无在线信令设备
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pure-Memory Relay Policy */}
      <section className="panel">
        <h2 style={{ fontSize: 17, marginBlockEnd: 14 }}>纯内存流式转发保护策略（热生效）</h2>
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
