import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { api, type DashboardData } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { EChartCanvas } from '../../components/EChartCanvas';
import { IconActivity } from '../../components/Icons';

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
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        padding: [10, 14],
        textStyle: { color: '#fafafa', fontSize: 12 }
      },
      legend: {
        top: 0,
        left: 'center',
        itemWidth: 12,
        itemHeight: 8,
        itemGap: 18,
        textStyle: { color: '#52525b', fontSize: 12 }
      },
      grid: { top: 48, left: 48, right: 48, bottom: 26 },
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
          min: 0,
          name: '内存（兆）',
          nameTextStyle: { color: '#71717a', fontSize: 11 },
          splitLine: { lineStyle: { color: '#f1f0ec', type: 'dashed' } },
          axisLabel: { color: '#71717a', fontSize: 10.5 }
        },
        {
          type: 'value',
          min: 0,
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
          smooth: 0.25,
          symbolSize: 5,
          lineStyle: { width: 2.5, color: '#0f766e' },
          itemStyle: { color: '#0f766e', borderColor: '#ffffff', borderWidth: 1.5 },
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
          smooth: 0.25,
          symbolSize: 4,
          lineStyle: { width: 2, color: '#c2410c', type: 'dashed' },
          itemStyle: { color: '#c2410c' },
          data: samples.map((s) => s.goroutines)
        }
      ]
    };
  }, [samples]);

  const diskSegments = useMemo(
    () => [
      { label: '安装包仓储', bytes: relBytes, color: '#111215' },
      { label: '按需资源包', bytes: resBytes, color: '#0f766e' },
      { label: '系统元数据库', bytes: dbBytes, color: '#c2410c' }
    ],
    [relBytes, resBytes, dbBytes]
  );

  const diskDonutOption = useMemo<EChartsOption>(() => {
    const relMB = Math.round((relBytes / (1024 * 1024)) * 100) / 100;
    const resMB = Math.round((resBytes / (1024 * 1024)) * 100) / 100;
    const dbMB = Math.max(0.01, Math.round((dbBytes / (1024 * 1024)) * 100) / 100);
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(17, 18, 21, 0.94)',
        borderColor: 'rgba(255, 255, 255, 0.12)',
        textStyle: { color: '#fafafa', fontSize: 12 },
        formatter: '{b}：<strong>{c} 兆字节</strong>（{d}%）'
      },
      title: {
        text: formatBytes(actualTotalDisk),
        subtext: '总磁盘占用',
        left: 'center',
        top: '39%',
        textStyle: { fontSize: 16, fontWeight: 700, color: '#111215' },
        subtextStyle: { fontSize: 11, color: '#71717a' },
        itemGap: 4
      },
      color: ['#111215', '#0f766e', '#c2410c'],
      series: [
        {
          name: '服务器存储构成',
          type: 'pie',
          radius: ['58%', '82%'],
          center: ['50%', '50%'],
          itemStyle: { borderRadius: 6, borderColor: '#ffffff', borderWidth: 2.5 },
          label: { show: false },
          data: [
            { name: '安装包仓储', value: relMB },
            { name: '按需资源包', value: resMB },
            { name: '系统元数据库', value: dbMB }
          ]
        }
      ]
    };
  }, [relBytes, resBytes, dbBytes, actualTotalDisk]);

  return (
    <div className="admin-stack">
      {/* Executive Page Header */}
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon" data-tone="celadon">
            <IconActivity size={20} />
          </span>
          <div>
            <h1 className="admin-hero-title">运行概览与实时监控</h1>
            <p className="admin-hero-sub">
              每 5 秒自动采集在线信令设备、访客规模、服务端内存波形、磁盘构成与零落盘转发速率
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className={`admin-card-pill ${serverRelayEnabled ? '' : 'admin-card-pill-celadon'}`}>
            <span className={`status-dot ${serverRelayEnabled ? 'status-dot-live' : ''}`} />
            <span>{serverRelayEnabled ? '跨网中继：按需允许' : '跨网中继：全服关闭'}</span>
          </span>
          <span className="admin-card-pill admin-card-pill-celadon">
            <span className="status-dot status-dot-live" />
            <span>用户文件落盘：{data?.relay.storedUserBytes ?? 0} 字节</span>
          </span>
        </div>
      </header>

      {/* 8 Elevated KPI Cards */}
      <div className="admin-kpi-grid" role="region" aria-label="核心运行指标">
        <article className="admin-kpi-card" data-tone="obsidian">
          <div className="admin-kpi-head">
            <span>累计独立访客</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{data?.analytics?.totalUniqueUsers ?? 0}</div>
          <div className="admin-kpi-sub">近七日活跃 {data?.analytics?.weekUniqueUsers ?? 0} 人</div>
        </article>

        <article className="admin-kpi-card" data-tone="celadon">
          <div className="admin-kpi-head">
            <span>今日活跃访客</span>
            <span className="status-dot status-dot-live status-dot-pulse" />
          </div>
          <div className="admin-kpi-value">{data?.analytics?.todayUniqueUsers ?? 0}</div>
          <div className="admin-kpi-sub">今日共产生 {data?.analytics?.todayEvents ?? 0} 次操作</div>
        </article>

        <article className="admin-kpi-card" data-tone="celadon">
          <div className="admin-kpi-head">
            <span>在线信令设备</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{data?.signaling.onlinePeers ?? 0}</div>
          <div className="admin-kpi-sub">
            同网房间 {data?.signaling.activeLanRooms ?? 0} · 已配对 {data?.signaling.pairedSessions ?? 0}
          </div>
        </article>

        <article className="admin-kpi-card" data-tone="terracotta">
          <div className="admin-kpi-head">
            <span>安装包累计下载</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{data?.totalDownloads ?? 0}</div>
          <div className="admin-kpi-sub">覆盖全国 {data?.analytics?.provinceCount ?? 0} 个省份</div>
        </article>

        <article className="admin-kpi-card" data-tone="obsidian">
          <div className="admin-kpi-head">
            <span>活跃流式转发会话</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{data?.relay.activeSessions ?? 0}</div>
          <div className="admin-kpi-sub">
            累计中继 {formatBytes(data?.relay.totalForwardedBytes ?? 0)} · 上限 {data?.relay.maxConcurrentSessions ?? 64} 路
          </div>
        </article>

        <article className="admin-kpi-card" data-tone="amber">
          <div className="admin-kpi-head">
            <span>实时转发速率</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{formatBytes(data?.relay.currentBytesPerSec ?? 0)}/秒</div>
          <div className="admin-kpi-sub">
            全局上限 {formatBytes(data?.relay.globalMaxBytesPerSec ?? 16 * 1024 * 1024)}/秒
          </div>
        </article>

        <article className="admin-kpi-card" data-tone={openDiag > 0 ? 'danger' : 'celadon'}>
          <div className="admin-kpi-head">
            <span>待处理诊断工单</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value" style={{ color: openDiag > 0 ? 'var(--danger)' : undefined }}>
            {openDiag}
          </div>
          <div className="admin-kpi-sub">自动聚合问题组 {data?.diagnostics?.uniqueGroups ?? 0}</div>
        </article>

        <article className="admin-kpi-card" data-tone="obsidian">
          <div className="admin-kpi-head">
            <span>生效中全局公告</span>
            <span className="admin-kpi-dot" />
          </div>
          <div className="admin-kpi-value">{data?.activeAnnouncements ?? 0}</div>
          <div className="admin-kpi-sub">实时同步至官网与安卓客户端</div>
        </article>
      </div>

      {/* Live ECharts Runtime Waveform + Disk Composition Ring */}
      <div className="viz-grid-map">
        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">服务端实时负载波形</h2>
              <p className="admin-card-sub">
                已连续稳定运行 {formatUptime(sys?.uptimeSec ?? 0)} · 持续采样堆内存与并发协程数
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className="admin-card-pill">堆内存 {formatBytes(sys?.heapAllocBytes ?? 0)}</span>
              <span className="admin-card-pill admin-card-pill-celadon">活跃协程 {sys?.goroutines ?? 0}</span>
            </div>
          </div>
          <EChartCanvas option={runtimeWaveOption} height={248} ariaLabel="服务端实时内存与协程监控波形图" />
        </section>

        <section className="admin-card">
          <div className="admin-card-head">
            <div>
              <h2 className="admin-card-title">服务器磁盘占用构成</h2>
              <p className="admin-card-sub">用户传输文件永久保持 0 字节，不落盘不留存</p>
            </div>
            <span className="admin-card-pill admin-card-pill-celadon">零用户文件</span>
          </div>
          <div style={{ display: 'grid', gap: 12 }}>
            <EChartCanvas option={diskDonutOption} height={172} ariaLabel="服务器磁盘构成环形图" />
            <div className="admin-channel-list">
              {diskSegments.map((seg) => {
                const pct = actualTotalDisk > 0 ? Math.round((seg.bytes / actualTotalDisk) * 1000) / 10 : 0;
                return (
                  <div key={seg.label} className="admin-channel-row">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ inlineSize: 9, blockSize: 9, borderRadius: 3, background: seg.color }} />
                      <span style={{ fontWeight: 500 }}>{seg.label}</span>
                    </span>
                    <span className="tabular" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                      <strong style={{ color: 'var(--ink-primary)' }}>{formatBytes(seg.bytes)}</strong> · {pct}%
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Active Server Relay Pipes with 1-click Disconnect */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">当前活跃跨网中继会话（{relaySessions.length}）</h2>
            <p className="admin-card-sub">
              仅当双端手动开启「临时跨网转发」时才会出现；同局域网点对点直连不占用此处任何带宽
            </p>
          </div>
          <span className="admin-card-pill">本进程累计中继 {formatBytes(data?.relay.totalForwardedBytes ?? 0)}</span>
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
                  <td colSpan={4} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 22 }}>
                    当前无活跃服务器中继会话（服务器转发流量消耗为 0）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Connected Signaling Peers */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">当前在线信令设备（{data?.livePeers?.length ?? 0}）</h2>
            <p className="admin-card-sub">仅交换极轻量级局域网配对元数据，文件传输全程不经过服务器</p>
          </div>
          <span className="admin-card-pill">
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
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">纯内存流式转发总闸与带宽保护策略</h2>
            <p className="admin-card-sub">
              修改后实时热生效；关闭总闸将直接拒绝一切跨网转发并断开现有管道，彻底保护服务器流量包
            </p>
          </div>
          <span className="admin-card-pill">即时热更新</span>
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
