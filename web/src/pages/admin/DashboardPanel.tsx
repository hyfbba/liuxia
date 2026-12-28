import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { api, type DashboardData } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { EChartCanvas } from '../../components/EChartCanvas';

interface TelemetrySample {
  timeLabel: string;
  heapMB: number;
  goroutines: number;
  relayMBps: number;
}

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
  const [samples, setSamples] = useState<TelemetrySample[]>([]);
  const [relayEnabled, setRelayEnabled] = useState(true);
  const [maxSessions, setMaxSessions] = useState(64);
  const [maxRateMB, setMaxRateMB] = useState(8);
  const [globalMaxRateMB, setGlobalMaxRateMB] = useState(16);
  const [idleSec, setIdleSec] = useState(60);
  const [saving, setSaving] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [savedTip, setSavedTip] = useState('');
  const [error, setError] = useState('');
  const formInitializedRef = useRef(false);
  const relaySwitchId = useId();

  const load = (syncForm = false) => {
    api
      .adminDashboard()
      .then((d) => {
        setData(d);
        setError('');
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const label = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        setSamples((prev) => {
          const next = [
            ...prev,
            {
              timeLabel: label,
              heapMB: Math.round(((d.system?.heapAllocBytes ?? 0) / (1024 * 1024)) * 10) / 10,
              goroutines: d.system?.goroutines ?? 0,
              relayMBps: Math.round(((d.relay.currentBytesPerSec ?? 0) / (1024 * 1024)) * 100) / 100
            }
          ];
          return next.slice(-24);
        });
        if (syncForm || !formInitializedRef.current) {
          formInitializedRef.current = true;
          setRelayEnabled(d.relay.relayEnabled !== false);
          setMaxSessions(d.relay.maxConcurrentSessions);
          setMaxRateMB(Math.max(1, Math.round(d.relay.maxBytesPerSec / (1024 * 1024))));
          setGlobalMaxRateMB(
            Math.max(1, Math.round((d.relay.globalMaxBytesPerSec ?? 16 * 1024 * 1024) / (1024 * 1024)))
          );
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
    if (
      !Number.isFinite(maxSessions) ||
      !Number.isFinite(maxRateMB) ||
      !Number.isFinite(globalMaxRateMB) ||
      !Number.isFinite(idleSec)
    ) {
      setError('请填写有效的数字流控参数');
      return;
    }
    setSaving(true);
    try {
      await api.adminUpdateRelaySettings({
        relayEnabled,
        maxConcurrentSessions: Math.min(2048, Math.max(0, Math.round(maxSessions))),
        maxBytesPerSec: Math.min(256, Math.max(1, Math.round(maxRateMB))) * 1024 * 1024,
        globalMaxBytesPerSec: Math.min(512, Math.max(1, Math.round(globalMaxRateMB))) * 1024 * 1024,
        idleTimeoutSec: Math.min(600, Math.max(10, Math.round(idleSec)))
      });
      setSavedTip(
        relayEnabled
          ? '流控策略已热更新并立即生效'
          : '已全服关闭跨网中继总闸：服务端现已彻底拒绝中继并断开现有中继管道，零流量消耗'
      );
      load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnectRelay = async (sessionId: string) => {
    if (!window.confirm(`确认立即强制断开中继会话 ${sessionId.slice(0, 12)}... 吗？`)) return;
    setDisconnectingId(sessionId);
    setError('');
    setSavedTip('');
    try {
      await api.adminDisconnectRelaySession(sessionId);
      setSavedTip(`已断开中继会话 ${sessionId.slice(0, 12)}...`);
      load(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '断开会话失败');
    } finally {
      setDisconnectingId(null);
    }
  };

  const sys = data?.system;
  const relBytes = sys?.diskReleasesBytes ?? 0;
  const resBytes = sys?.diskResourcesBytes ?? 0;
  const dbBytes = sys?.diskDbBytes ?? 0;
  const actualTotalDisk = relBytes + resBytes + dbBytes;
  const openDiag = data?.diagnostics?.openCount ?? data?.crashCount ?? 0;
  const relaySessions = data?.relay.sessions || [];
  const serverRelayEnabled = data?.relay.relayEnabled !== false;

  const runtimeWaveOption = useMemo<EChartsOption>(() => {
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12 }
      },
      legend: {
        top: 0,
        right: 6,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      grid: { top: 34, left: 44, right: 44, bottom: 26 },
      xAxis: {
        type: 'category',
        data: samples.map((s) => s.timeLabel),
        axisLine: { lineStyle: { color: '#e4e4e7' } },
        axisTick: { show: false },
        axisLabel: { color: '#71717a', fontSize: 10.5 }
      },
      yAxis: [
        {
          type: 'value',
          name: '内存（兆）',
          nameTextStyle: { color: '#71717a', fontSize: 11 },
          splitLine: { lineStyle: { color: '#f1f1f3', type: 'dashed' } },
          axisLabel: { color: '#71717a', fontSize: 10.5 }
        },
        {
          type: 'value',
          name: '协程数',
          minInterval: 1,
          nameTextStyle: { color: '#71717a', fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: '#71717a', fontSize: 10.5 }
        }
      ],
      series: [
        {
          name: '堆内存占用',
          type: 'line',
          smooth: 0.35,
          symbolSize: 5,
          lineStyle: { width: 2.4, color: '#0f766e' },
          itemStyle: { color: '#0f766e' },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(15, 118, 110, 0.22)' },
                { offset: 1, color: 'rgba(15, 118, 110, 0.01)' }
              ]
            }
          },
          data: samples.map((s) => s.heapMB)
        },
        {
          name: '活跃协程',
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.35,
          symbolSize: 4,
          lineStyle: { width: 2, color: '#c2410c', type: 'dashed' },
          itemStyle: { color: '#c2410c' },
          data: samples.map((s) => s.goroutines)
        }
      ]
    };
  }, [samples]);

  const diskDonutOption = useMemo<EChartsOption>(() => {
    const relMB = Math.round((relBytes / (1024 * 1024)) * 100) / 100;
    const resMB = Math.round((resBytes / (1024 * 1024)) * 100) / 100;
    const dbMB = Math.max(0.01, Math.round((dbBytes / (1024 * 1024)) * 100) / 100);
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: '#111215',
        borderColor: '#27272a',
        textStyle: { color: '#fafafa', fontSize: 12 },
        formatter: '{b}：<strong>{c} 兆字节</strong>（{d}%）'
      },
      legend: {
        bottom: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      color: ['#111215', '#0f766e', '#c2410c'],
      series: [
        {
          name: '服务器存储构成',
          type: 'pie',
          radius: ['52%', '76%'],
          center: ['50%', '43%'],
          itemStyle: { borderRadius: 6, borderColor: '#ffffff', borderWidth: 2 },
          label: { show: false },
          data: [
            { name: '安装包仓储', value: relMB },
            { name: '按需资源包', value: resMB },
            { name: '系统元数据库', value: dbMB }
          ]
        }
      ]
    };
  }, [relBytes, resBytes, dbBytes]);

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22 }}>运行概览与实时监控</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            每 5 秒自动采集在线设备、访客规模、服务内存波形、存储构成与零落盘转发速率
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className={`badge ${serverRelayEnabled ? '' : 'badge-success'}`} style={{ padding: '5px 11px', background: '#ffffff' }}>
            <span className={`status-dot ${serverRelayEnabled ? 'status-dot-live' : ''}`} />
            <span>{serverRelayEnabled ? '跨网中继总闸：允许按需' : '跨网中继总闸：已关闭（绝对零流量）'}</span>
          </div>
          <div className="badge" style={{ padding: '5px 11px', background: '#ffffff' }}>
            <span className="status-dot status-dot-live" />
            <span className="tabular">用户文件落盘：{data?.relay.storedUserBytes ?? 0} 字节</span>
          </div>
        </div>
      </div>

      {/* Balanced 4x2 Architectural Hairline Metric Strip (Pure Chinese) */}
      <div className="metric-strip" role="region" aria-label="核心运行指标">
        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>累计独立访客</span>
          </div>
          <div className="metric-cell-value">{data?.analytics?.totalUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">近七日活跃 {data?.analytics?.weekUniqueUsers ?? 0} 人</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>今日活跃访客</span>
            <span className="status-dot status-dot-live status-dot-pulse" />
          </div>
          <div className="metric-cell-value">{data?.analytics?.todayUniqueUsers ?? 0}</div>
          <div className="metric-cell-sub">今日操作 {data?.analytics?.todayEvents ?? 0} 次</div>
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
          <div className="metric-cell-sub">覆盖 {data?.analytics?.provinceCount ?? 0} 个省份与地区</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>活跃流式转发会话</span>
          </div>
          <div className="metric-cell-value">{data?.relay.activeSessions ?? 0}</div>
          <div className="metric-cell-sub">
            累计中继 {formatBytes(data?.relay.totalForwardedBytes ?? 0)} · 上限 {data?.relay.maxConcurrentSessions ?? 64} 路
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>实时转发速率</span>
          </div>
          <div className="metric-cell-value">{formatBytes(data?.relay.currentBytesPerSec ?? 0)}/秒</div>
          <div className="metric-cell-sub">
            全局上限 {formatBytes(data?.relay.globalMaxBytesPerSec ?? 16 * 1024 * 1024)}/秒
          </div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>待处理诊断工单</span>
            {openDiag > 0 && <span className="status-dot" style={{ color: 'var(--danger)' }} />}
          </div>
          <div className="metric-cell-value" style={{ color: openDiag > 0 ? 'var(--danger)' : undefined }}>
            {openDiag}
          </div>
          <div className="metric-cell-sub">聚合问题组 {data?.diagnostics?.uniqueGroups ?? 0}</div>
        </div>

        <div className="metric-cell">
          <div className="metric-cell-head">
            <span>生效中全局公告</span>
          </div>
          <div className="metric-cell-value">{data?.activeAnnouncements ?? 0}</div>
          <div className="metric-cell-sub">实时推送至官网与安卓端</div>
        </div>
      </div>

      {/* Live ECharts Runtime Waveform + Disk Composition Ring */}
      <div className="viz-grid-map">
        <section className="panel" style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <h2 style={{ fontSize: 15.5 }}>服务端实时负载波形</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                连续运行 {formatUptime(sys?.uptimeSec ?? 0)} · 实时监测堆内存与并发协程数
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span className="badge">堆内存 {formatBytes(sys?.heapAllocBytes ?? 0)}</span>
              <span className="badge">活跃协程 {sys?.goroutines ?? 0}</span>
            </div>
          </div>
          <EChartCanvas option={runtimeWaveOption} height={240} ariaLabel="服务端实时内存与协程监控波形图" />
        </section>

        <section className="panel" style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <h2 style={{ fontSize: 15.5 }}>服务器磁盘占用构成</h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                总计 {formatBytes(actualTotalDisk)} · 用户传输文件永久保持 0 字节
              </p>
            </div>
          </div>
          <EChartCanvas option={diskDonutOption} height={240} ariaLabel="服务器磁盘构成环形图" />
        </section>
      </div>

      {/* Active Server Relay Pipes with 1-click Disconnect */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ fontSize: 15.5 }}>当前活跃跨网中继会话（{relaySessions.length}）</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              仅当双端手动开启「临时跨网转发」时才会出现；同局域网点对点直连不占用此处任何带宽
            </p>
          </div>
          <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            本进程累计中继：{formatBytes(data?.relay.totalForwardedBytes ?? 0)}
          </span>
        </div>
        <div tabIndex={0} role="region" aria-label="活跃中继会话表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>会话标识</th>
                <th>已持续时长</th>
                <th>已转发体积</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {relaySessions.map((sess) => (
                <tr key={sess.sessionId}>
                  <th className="mono" style={{ fontSize: 12 }}>{sess.sessionId}</th>
                  <td data-label="已持续时长">{formatUptime(sess.durationSec)}</td>
                  <td data-label="已转发体积" className="tabular">{formatBytes(sess.forwardedBytes)}</td>
                  <td data-label="操作">
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={disconnectingId === sess.sessionId}
                      onClick={() => void handleDisconnectRelay(sess.sessionId)}
                    >
                      {disconnectingId === sess.sessionId ? '断开中...' : '强制断开'}
                    </button>
                  </td>
                </tr>
              ))}
              {relaySessions.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 20 }}>
                    当前无活跃服务器中继会话（服务器转发流量消耗为 0）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Connected Signaling Peers */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 15.5 }}>当前在线信令设备（{data?.livePeers?.length ?? 0}）</h2>
          <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
            同网房间 {data?.signaling.activeLanRooms ?? 0} · 已配对 {data?.signaling.pairedSessions ?? 0}
          </span>
        </div>
        <div tabIndex={0} role="region" aria-label="当前在线设备表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>终端类型</th>
                <th>同网分组编号</th>
                <th>在线时长</th>
                <th>连接状态</th>
              </tr>
            </thead>
            <tbody>
              {(data?.livePeers || []).map((peer) => (
                <tr key={peer.peerId}>
                  <th>{peer.name}</th>
                  <td data-label="终端类型">
                    {peer.deviceType === 'android' ? '安卓客户端' : peer.deviceType === 'mobile' ? '手机网页端' : '电脑网页端'}
                  </td>
                  <td data-label="同网分组编号" className="mono" style={{ fontSize: 12.5 }}>
                    分组-{peer.lanRoomTag}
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

      {/* Pure-Memory Relay Policy + Master Kill-Switch */}
      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div>
          <h2 style={{ fontSize: 15.5 }}>纯内存流式转发总闸与带宽保护策略（热生效）</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
            关闭总闸后服务端将直接拒绝所有跨网转发请求并断开现有中继管道，确保服务器不产生任何文件转发流量
          </p>
        </div>

        <form onSubmit={handleSaveSettings} style={{ display: 'grid', gap: 14 }}>
          <div className="switch-row">
            <label htmlFor={relaySwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>允许跨网加密中继（服务端总闸）</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                {relayEnabled
                  ? '已开启：仅当客户端明确授权临时跨网时才转发密文流，绝不落盘'
                  : '已关闭：全局硬阻断一切中继请求，彻底保护云服务器流量包'}
              </span>
            </label>
            <input
              id={relaySwitchId}
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={relayEnabled}
              onChange={(e) => setRelayEnabled(e.target.checked)}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: 14,
              alignItems: 'end'
            }}
          >
            <div className="field">
              <label htmlFor="cfg-max-sess">最大并发会话数（0~2048）</label>
              <input
                id="cfg-max-sess"
                type="number"
                min={0}
                max={2048}
                className="input"
                value={maxSessions}
                onChange={(e) => setMaxSessions(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="cfg-max-rate">单会话速率上限（兆/秒，最大 256）</label>
              <input
                id="cfg-max-rate"
                type="number"
                min={1}
                max={256}
                className="input"
                value={maxRateMB}
                onChange={(e) => setMaxRateMB(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="cfg-global-rate">全局总带宽上限（兆/秒，最大 512）</label>
              <input
                id="cfg-global-rate"
                type="number"
                min={1}
                max={512}
                className="input"
                value={globalMaxRateMB}
                onChange={(e) => setGlobalMaxRateMB(Number(e.target.value))}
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
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? '保存中...' : '保存并热更新'}
            </button>
          </div>
        </form>

        {savedTip && <div className="notice-banner notice-banner-success">{savedTip}</div>}
        {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      </section>
    </div>
  );
}
