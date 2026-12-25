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
      setSavedTip('流控配置已热更新并立即生效');
      load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    }
  };

  const sys = data?.system;
  const relBytes = sys?.diskReleasesBytes ?? 0;
  const resBytes = sys?.diskResourcesBytes ?? 0;
  const dbBytes = sys?.diskDbBytes ?? 0;
  const totalDisk = Math.max(1, relBytes + resBytes + dbBytes);
  const openDiag = data?.diagnostics?.openCount ?? data?.crashCount ?? 0;

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22 }}>运行概览与实时监控</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            每 5 秒自动同步信令在线设备、用户规模、内存与存储构成及零落盘转发速率
          </p>
        </div>
        <div className="badge" style={{ padding: '5px 11px', background: '#ffffff' }}>
          <span className="status-dot status-dot-live" />
          <span className="tabular">用户文件落盘：{data?.relay.storedUserBytes ?? 0} B</span>
        </div>
      </div>

      {/* Balanced 4x2 Architectural Hairline Metric Strip (Zero Empty Grid Cells) */}
      <div className="metric-strip" role="region" aria-label="核心运行指标">
        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>累计独立用户（UV）</span>
          </div>
          <div className="metric-cell-value">{data?.analytics?.totalUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">近 7 日活跃 {data?.analytics?.weekUniqueUsers ?? 0}</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>今日活跃用户（DAU）</span>
            <span className="status-dot status-dot-live" />
          </div>
          <div className="metric-cell-value">{data?.analytics?.todayUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">今日事件 {data?.analytics?.todayEvents ?? 0} 次</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>在线信令设备</span>
          </div>
          <div className="metric-cell-value">{data?.signaling.onlinePeers ?? 0}</div>
          <div className="metric-cell-sub">
            同网房间 {data?.signaling.activeLanRooms ?? 0} · 配对 {data?.signaling.pairedSessions ?? 0}
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>安装包累计下载</span>
          </div>
          <div className="metric-cell-value">{data?.totalDownloads ?? 0}</div>
          <div className="metric-cell-sub">覆盖 {data?.analytics?.provinceCount ?? 0} 个省份/地区</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>活跃流式转发会话</span>
          </div>
          <div className="metric-cell-value">{data?.relay.activeSessions ?? 0}</div>
          <div className="metric-cell-sub">上限 {data?.relay.maxConcurrentSessions ?? 64} 路并发</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>实时转发速率</span>
          </div>
          <div className="metric-cell-value">{formatBytes(data?.relay.currentBytesPerSec ?? 0)}/s</div>
          <div className="metric-cell-sub">纯内存有界流控</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>待处理诊断问题</span>
            {openDiag > 0 && <span className="status-dot" style={{ color: 'var(--danger)' }} />}
          </div>
          <div className="metric-cell-value" style={{ color: openDiag > 0 ? 'var(--danger)' : undefined }}>
            {openDiag}
          </div>
          <div className="metric-cell-sub">聚类问题组 {data?.diagnostics?.uniqueGroups ?? 0}</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>生效中全局公告</span>
          </div>
          <div className="metric-cell-value">{data?.activeAnnouncements ?? 0}</div>
          <div className="metric-cell-sub">同步推送至官网与安卓端</div>
        </div>
      </div>

      {/* System Runtime & Monochrome Disk Composition */}
      <section className="panel" style={{ display: 'grid', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 15.5 }}>服务端运行时与磁盘构成</h2>
          <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            {sys?.goVersion || 'Go Runtime'} · 连续运行 {formatUptime(sys?.uptimeSec ?? 0)}
          </span>
        </div>

        <div className="metric-strip" style={{ boxShadow: 'none' }}>
          <div className="metric-cell" style={{ padding: '14px 16px' }}>
            <div className="metric-cell-head"><span>活跃协程</span></div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{sys?.goroutines ?? 0}</div>
          </div>
          <div className="metric-cell" style={{ padding: '14px 16px' }}>
            <div className="metric-cell-head"><span>堆内存占用</span></div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatBytes(sys?.heapAllocBytes ?? 0)}</div>
          </div>
          <div className="metric-cell" style={{ padding: '14px 16px' }}>
            <div className="metric-cell-head"><span>APK 安装包仓储</span></div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatBytes(relBytes)}</div>
          </div>
          <div className="metric-cell" style={{ padding: '14px 16px' }}>
            <div className="metric-cell-head"><span>资源包与数据库</span></div>
            <div className="mono" style={{ fontSize: 19, fontWeight: 600 }}>{formatBytes(resBytes + dbBytes)}</div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12, color: 'var(--ink-tertiary)' }}>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ inlineSize: 8, blockSize: 8, borderRadius: 2, background: '#18181b' }} />
                <span>APK 仓储 {formatBytes(relBytes)}</span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ inlineSize: 8, blockSize: 8, borderRadius: 2, background: '#71717a' }} />
                <span>资源包 {formatBytes(resBytes)}</span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ inlineSize: 8, blockSize: 8, borderRadius: 2, background: '#d4d4d8' }} />
                <span>元数据库 {formatBytes(dbBytes)}</span>
              </span>
            </div>
            <span className="mono">总计 {formatBytes(totalDisk)}（用户文件 0 B）</span>
          </div>
          <div style={{ display: 'flex', blockSize: 6, borderRadius: 999, overflow: 'hidden', background: 'var(--surface-subtle)' }}>
            <div style={{ width: `${(relBytes / totalDisk) * 100}%`, background: '#18181b' }} />
            <div style={{ width: `${(resBytes / totalDisk) * 100}%`, background: '#71717a' }} />
            <div style={{ width: `${(dbBytes / totalDisk) * 100}%`, background: '#d4d4d8' }} />
          </div>
        </div>
      </section>

      {/* Live Connected Signaling Peers */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 15.5 }}>当前在线信令设备（{data?.livePeers?.length ?? 0}）</h2>
          <span className="mono" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            同网房间 {data?.signaling.activeLanRooms ?? 0} · 已配对 {data?.signaling.pairedSessions ?? 0}
          </span>
        </div>
        <div tabIndex={0} role="region" aria-label="当前在线设备表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>终端类型</th>
                <th>局域网分组</th>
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
                  <td data-label="局域网分组" className="mono" style={{ fontSize: 12.5 }}>
                    LAN-{peer.lanRoomTag}
                  </td>
                  <td data-label="在线时长">{formatUptime(peer.connectedSec)}</td>
                  <td data-label="连接状态">
                    <span className={`badge ${peer.paired ? 'badge-success' : ''}`}>
                      <span className={`status-dot ${peer.paired ? 'status-dot-live' : ''}`} />
                      <span>{peer.paired ? '已配对传输' : '在线待配对'}</span>
                    </span>
                  </td>
                </tr>
              ))}
              {(data?.livePeers || []).length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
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
        <h2 style={{ fontSize: 15.5, marginBlockEnd: 14 }}>纯内存流式转发保护策略（热生效）</h2>
        <form
          onSubmit={handleSaveSettings}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, alignItems: 'end' }}
        >
          <div className="field">
            <label htmlFor="cfg-max-sess">最大并发会话数</label>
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
            <label htmlFor="cfg-max-rate">单会话速率上限（MB/s）</label>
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
            <label htmlFor="cfg-idle">空闲断连超时（秒）</label>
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
