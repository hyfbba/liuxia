import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  formatLocalTime,
  type OnlineDeviceInfo,
  type RecentVisitInfo
} from '../../api/client';
import { copyTextReliable } from '../../protocol/clipboard';
import { IconActivity, IconDesktop, IconPhone, IconShield, IconTransfer } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';
import { AdminSlideDrawer, AnimatedNumber } from './AdminWidgets';

type DeviceFilter = 'all' | 'android' | 'desktop' | 'mobile' | 'signal' | 'paired';

const CLIENT_TYPE_LABEL: Record<string, string> = {
  android: '安卓客户端',
  desktop: '电脑网页端',
  mobile: '手机网页端'
};

function formatOnlineDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m} 分 ${remS} 秒`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h} 小时 ${remM} 分`;
}

function formatDeviceGeo(d: OnlineDeviceInfo): string {
  const parts = [d.province || '解析中'];
  if (d.city && d.city !== d.province) parts.push(d.city);
  if (d.isp) parts.push(d.isp);
  return parts.join(' · ');
}

export function OnlineDevicesPanel() {
  const live = useAdminLive();
  const [devices, setDevices] = useState<OnlineDeviceInfo[]>(live.onlineDevices);
  const [summary, setSummary] = useState(live.onlineSummary);
  const [filter, setFilter] = useState<DeviceFilter>('all');
  const [query, setQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [syncedAtMs, setSyncedAtMs] = useState(() => Date.now());
  const [disconnectingPeerId, setDisconnectingPeerId] = useState<string | null>(null);
  const [commandingId, setCommandingId] = useState<string | null>(null);
  const [detailDevice, setDetailDevice] = useState<OnlineDeviceInfo | null>(null);
  const [banModalDevice, setBanModalDevice] = useState<OnlineDeviceInfo | null>(null);
  const [banMode, setBanMode] = useState<'device' | 'device_ip' | 'device_cidr'>('device');
  const [banBusy, setBanBusy] = useState(false);
  const banDialogRef = useRef<HTMLDialogElement | null>(null);
  const [trajectory, setTrajectory] = useState<RecentVisitInfo[]>([]);
  const [trajLoading, setTrajLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const dlg = banDialogRef.current;
    if (!dlg) return;
    if (banModalDevice) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [banModalDevice]);

  // Mirror shared live context immediately whenever SSE presence_sync or dashboard push arrives
  useEffect(() => {
    setDevices(live.onlineDevices);
    setSummary(live.onlineSummary);
    setSyncedAtMs(Date.now());
  }, [live.onlineDevices, live.onlineSummary]);

  // Direct silent refresh when devices tick bumps (e.g., SSE presence/signal event)
  const fetchOnline = (silent = false) => {
    if (!silent) setError('');
    api
      .adminOnlineDevices()
      .then((res) => {
        setDevices(res.devices || []);
        setSummary(res.summary);
        setSyncedAtMs(Date.now());
        setError('');
      })
      .catch((err) => {
        if (!silent) setError(err instanceof Error ? err.message : '拉取在线设备列表失败');
      });
  };

  useEffect(() => {
    fetchOnline(true);
  }, [live.ticks.devices]);

  // 1-second local clock so online duration ticks smoothly without extra server calls
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Load device recent activity trajectory when drawer opens
  useEffect(() => {
    if (!detailDevice) {
      setTrajectory([]);
      return;
    }
    let cancelled = false;
    setTrajLoading(true);
    api
      .adminVisitorTrajectory('', detailDevice.ip, 40)
      .then((res) => {
        if (!cancelled) setTrajectory(res.visits || []);
      })
      .catch(() => {
        if (!cancelled) setTrajectory([]);
      })
      .finally(() => {
        if (!cancelled) setTrajLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailDevice?.deviceId, detailDevice?.ip]);

  const elapsedSinceSyncSec = Math.max(0, Math.floor((nowMs - syncedAtMs) / 1000));

  const filteredDevices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((d) => {
      if (filter === 'android' && d.clientType !== 'android') return false;
      if (filter === 'desktop' && d.clientType !== 'desktop') return false;
      if (filter === 'mobile' && d.clientType !== 'mobile') return false;
      if (filter === 'signal' && !d.signalOnline) return false;
      if (filter === 'paired' && !d.paired) return false;
      if (!q) return true;
      return [
        d.deviceName,
        d.brand,
        d.model,
        d.osName,
        d.browserName,
        d.appVersion,
        d.ip,
        d.province,
        d.city,
        d.isp,
        d.currentView,
        d.networkType
      ]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(q));
    });
  }, [devices, filter, query]);

  const handleDisconnectPeer = async (peerId: string, name: string) => {
    if (!window.confirm(`确认强制断开设备「${name}」的互传信令连接吗？`)) return;
    setDisconnectingPeerId(peerId);
    setError('');
    setNotice('');
    try {
      await api.adminDisconnectSignalingPeer(peerId);
      setNotice(`已断开「${name}」的局域网互传信令连接`);
      fetchOnline(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '断开设备连接失败');
    } finally {
      setDisconnectingPeerId(null);
    }
  };

  const handleCopyAddress = async (ip: string) => {
    const ok = await copyTextReliable(ip);
    if (ok) setNotice(`已复制来源地址 ${ip}`);
  };

  const handleRequestDiag = async (d: OnlineDeviceInfo) => {
    setCommandingId(d.deviceId);
    setError('');
    setNotice('');
    try {
      const res = await api.adminSendDeviceCommand(d.deviceId, {
        type: 'request_diag',
        message: '管理员远程请求上传最新脱敏诊断日志'
      });
      setNotice(
        res.deliveredLive
          ? `已秒级直达「${d.deviceName}」，设备正在自动上传最新诊断日志至「智能日志」`
          : `已向「${d.deviceName}」下发诊断拉取指令，设备联网响应后将自动上传`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '下发远程指令失败');
    } finally {
      setCommandingId(null);
    }
  };

  const handleSendNotice = async (d: OnlineDeviceInfo) => {
    const msg = window.prompt(`向在线设备「${d.deviceName}」发送一条即时提醒内容：`, '管理员正在协助排查您的连接状态');
    if (!msg || !msg.trim()) return;
    setCommandingId(d.deviceId);
    setError('');
    setNotice('');
    try {
      const res = await api.adminSendDeviceCommand(d.deviceId, {
        type: 'toast_notice',
        message: msg.trim()
      });
      setNotice(
        res.deliveredLive
          ? `已秒级实时送达「${d.deviceName}」屏幕提醒`
          : `已向「${d.deviceName}」写入提醒队列，设备活跃时即刻展示`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送提醒失败');
    } finally {
      setCommandingId(null);
    }
  };

  const suggestSubnetCidr = (ip: string): string | null => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
    if (!m) return null;
    const nums = m.slice(1).map(Number);
    if (nums.some((n) => n < 0 || n > 255)) return null;
    return `${nums[0]}.${nums[1]}.${nums[2]}.0/24`;
  };

  const openBanModal = (d: OnlineDeviceInfo) => {
    setError('');
    setNotice('');
    setBanMode(d.deviceId ? 'device' : 'device_ip');
    setBanModalDevice(d);
  };

  const confirmBanDevice = async () => {
    const d = banModalDevice;
    if (!d) return;
    setBanBusy(true);
    setError('');
    setNotice('');
    try {
      let totalKicked = 0;
      const rulesAdded: string[] = [];
      const devIdClean = (d.deviceId || '').trim();
      if (devIdClean) {
        const resDev = await api.adminAddBlocklist({
          ip: `device:${devIdClean}`,
          reason: `在实时在线设备中精准封禁设备（${d.deviceName}）`,
          ttlHours: 24
        });
        totalKicked += resDev.kickedConnections ?? 0;
        rulesAdded.push(resDev.ip);
      }
      if (banMode === 'device_ip' && d.ip) {
        const resIp = await api.adminAddBlocklist({
          ip: d.ip,
          reason: `在实时在线设备中封禁地址（${d.deviceName}）`,
          ttlHours: 24,
          allowSelfIp: true
        });
        totalKicked += resIp.kickedConnections ?? 0;
        rulesAdded.push(resIp.ip);
      } else if (banMode === 'device_cidr' && d.ip) {
        const cidr = suggestSubnetCidr(d.ip) || d.ip;
        const resCidr = await api.adminAddBlocklist({
          ip: cidr,
          reason: `在实时在线设备中封禁浮动网段（${d.deviceName}）`,
          ttlHours: 24,
          allowSelfIp: true
        });
        totalKicked += resCidr.kickedConnections ?? 0;
        rulesAdded.push(resCidr.ip);
      }
      setNotice(
        totalKicked > 0
          ? `已封禁 ${rulesAdded.join(' + ')}（24 小时），并立即踢断 ${totalKicked} 条在线连接`
          : `已加入黑名单：${rulesAdded.join(' + ')}（24 小时，管理后台不受影响）`
      );
      setBanModalDevice(null);
      setDetailDevice(null);
      fetchOnline(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '封禁设备失败');
      setBanModalDevice(null);
    } finally {
      setBanBusy(false);
    }
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconPhone size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">全端实时在线设备监控</h1>
            <p className="admin-hero-sub">
              毫秒级感知当前在线的安卓客户端、电脑网页端与手机网页端，实时呈现型号、系统、电量、网络与所在模块（纯内存统计、零磁盘留存）
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">
            <span className="admin-live-dot" data-paused={live.paused ? 'true' : 'false'} />
            <span>{live.connected ? '实时推送在线' : '自动同步在线'}</span>
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => fetchOnline(false)}>
            立即同步
          </button>
        </div>
      </header>

      {error && <div className="notice-banner notice-banner-danger">{error}</div>}
      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}

      {/* 4 Real-Time Online KPI Cards */}
      <div className="admin-kpi-grid" role="region" aria-label="实时在线设备汇总">
        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle">
            <IconActivity size={18} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head">
              <span>当前在线设备总数</span>
              <span className="admin-live-dot" data-paused={summary.totalOnline === 0 ? 'true' : 'false'} />
            </div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={summary.totalOnline} suffix=" 台" />
            </div>
            <div className="admin-kpi-sub">退出后台或关闭页面后即时离线</div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle">
            <IconPhone size={18} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>安卓客户端在线</span></div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={summary.androidOnline} suffix=" 台" />
            </div>
            <div className="admin-kpi-sub">含型号、电量、网络与所在功能页</div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle">
            <IconDesktop size={18} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>网页端活跃终端</span></div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={summary.desktopOnline + summary.mobileOnline} suffix=" 台" />
            </div>
            <div className="admin-kpi-sub">
              电脑端 {summary.desktopOnline} 台 · 手机网页 {summary.mobileOnline} 台
            </div>
          </div>
        </article>

        <article className="admin-kpi-card">
          <span className="admin-kpi-squircle">
            <IconTransfer size={18} />
          </span>
          <div className="admin-kpi-body">
            <div className="admin-kpi-head"><span>互传通道与配对</span></div>
            <div className="admin-kpi-value">
              <AnimatedNumber value={summary.signalOnline} suffix=" 台" />
            </div>
            <div className="admin-kpi-sub">
              已建立双端配对 {summary.pairedCount} 台
            </div>
          </div>
        </article>
      </div>

      {/* Live Online Device Table */}
      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <div>
            <h2 className="admin-card-title">实时在线设备列表（{filteredDevices.length}）</h2>
            <p className="admin-card-sub">
              新设备打开软件或网页后自动浮现，无需手动刷新；点击任意设备查看完整硬件画像与历史轨迹
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="input"
              style={{ inlineSize: 240, maxInlineSize: '100%' }}
              placeholder="搜索设备名、型号、省市或模块..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            padding: '10px 20px',
            borderBlockEnd: '1px solid var(--adm-border)',
            background: 'var(--adm-surface-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {(
              [
                ['all', `全部在线（${summary.totalOnline}）`],
                ['android', `安卓客户端（${summary.androidOnline}）`],
                ['desktop', `电脑网页端（${summary.desktopOnline}）`],
                ['mobile', `手机网页端（${summary.mobileOnline}）`],
                ['signal', `互传待命（${summary.signalOnline}）`],
                ['paired', `配对传输中（${summary.pairedCount}）`]
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn btn-sm ${filter === k ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 12, color: 'var(--adm-ink-3)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <IconShield size={13} />
            <span>仅采集设备基础运行状态，不读取任何用户文件或隐私数据</span>
          </span>
        </div>

        <div tabIndex={0} role="region" aria-label="在线设备列表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">在线设备与当前模块</th>
                <th scope="col">系统与客户端版本</th>
                <th scope="col">硬件、网络与电量</th>
                <th scope="col">来源地址与归属地</th>
                <th scope="col">在线时长与通道</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredDevices.map((d) => {
                const liveOnlineSec = d.onlineSec + elapsedSinceSyncSec;
                const isAndroid = d.clientType === 'android';
                const isLowBattery = d.batteryLevel >= 0 && d.batteryLevel <= 20 && !d.isCharging;
                return (
                  <tr
                    key={`${d.deviceId}_${d.peerId || ''}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setDetailDevice(d)}
                  >
                    <th data-label="在线设备与当前模块">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span className="admin-kpi-squircle" style={{ inlineSize: 34, blockSize: 34, borderRadius: 8 }}>
                          {isAndroid || d.clientType === 'mobile' ? <IconPhone size={15} /> : <IconDesktop size={15} />}
                        </span>
                        <div style={{ display: 'grid', gap: 2, minInlineSize: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className="admin-live-dot" />
                            <strong style={{ fontSize: 13.5, color: 'var(--adm-ink)' }}>{d.deviceName}</strong>
                            <span className="badge">{CLIENT_TYPE_LABEL[d.clientType] || d.clientType}</span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                            当前所在：<span style={{ color: 'var(--adm-ink-2)', fontWeight: 500 }}>{d.currentView || '活跃中'}</span>
                            {d.model && d.model !== d.deviceName ? ` · 型号 ${d.model}` : ''}
                          </div>
                        </div>
                      </div>
                    </th>
                    <td data-label="系统与客户端版本">
                      <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--adm-ink)' }}>
                        {d.osName || '未知系统'}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                        {d.appVersion ? `流匣 ${d.appVersion}${d.abi ? ` (${d.abi})` : ''}` : d.browserName || '网页浏览器'}
                      </div>
                    </td>
                    <td data-label="硬件、网络与电量">
                      <div className="tabular" style={{ fontSize: 12.5, color: 'var(--adm-ink)' }}>
                        {[d.screenRes, d.hardwareSpec].filter(Boolean).join(' · ') || '标准终端'}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBlockStart: 3, flexWrap: 'wrap' }}>
                        {d.networkType && <span className="badge">{d.networkType}</span>}
                        {d.batteryLevel >= 0 && (
                          <span className={`badge ${isLowBattery ? 'badge-danger' : d.isCharging ? 'badge-success' : ''}`}>
                            {d.isCharging ? `充电中 ${d.batteryLevel}%` : `电量 ${d.batteryLevel}%`}
                          </span>
                        )}
                      </div>
                    </td>
                    <td data-label="来源地址与归属地">
                      <div className="mono" style={{ fontSize: 12.5, fontWeight: 500 }}>{d.ip || '—'}</div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>{formatDeviceGeo(d)}</div>
                    </td>
                    <td data-label="在线时长与通道">
                      <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--adm-ink)' }}>
                        已在线 {formatOnlineDuration(liveOnlineSec)}
                      </div>
                      <div style={{ marginBlockStart: 3 }}>
                        {d.paired ? (
                          <span className="badge badge-success">
                            已配对{d.pairedWithName ? ` · ${d.pairedWithName}` : ''}
                          </span>
                        ) : d.signalOnline ? (
                          <span className="badge">互传待命</span>
                        ) : (
                          <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>前台活跃</span>
                        )}
                      </div>
                    </td>
                    <td data-label="操作" onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                          onClick={() => setDetailDevice(d)}
                        >
                          详情
                        </button>
                        {isAndroid && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                            disabled={commandingId === d.deviceId}
                            onClick={() => void handleRequestDiag(d)}
                          >
                            拉取日志
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                          disabled={commandingId === d.deviceId}
                          onClick={() => void handleSendNotice(d)}
                        >
                          发提醒
                        </button>
                        {d.signalOnline && d.peerId && (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ minBlockSize: 28, padding: '0 10px', fontSize: 12 }}
                            disabled={disconnectingPeerId === d.peerId}
                            onClick={() => void handleDisconnectPeer(d.peerId!, d.deviceName)}
                          >
                            {disconnectingPeerId === d.peerId ? '断开中' : '断开'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filteredDevices.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: 36, textAlign: 'center' }}>
                    <div style={{ display: 'grid', gap: 6, justifyItems: 'center', color: 'var(--adm-ink-3)' }}>
                      <strong style={{ color: 'var(--adm-ink)', fontSize: 14 }}>
                        {devices.length === 0 ? '当前暂无在线终端' : '没有符合筛选条件的在线设备'}
                      </strong>
                      <span style={{ fontSize: 12.5, maxInlineSize: '54ch' }}>
                        {devices.length === 0
                          ? '当手机打开流匣客户端，或电脑/手机浏览器访问流匣官网与网页互传时，设备信息将在 1 秒内自动出现在此处。'
                          : '请切换上方终端类型或清空搜索关键词。'}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Slide-Over Complete Hardware & Trajectory Inspector Drawer */}
      <AdminSlideDrawer
        open={Boolean(detailDevice)}
        title={detailDevice ? `在线设备完整画像 · ${detailDevice.deviceName}` : '设备详情'}
        subtitle={
          detailDevice
            ? `${CLIENT_TYPE_LABEL[detailDevice.clientType] || detailDevice.clientType} · ${formatDeviceGeo(detailDevice)}`
            : undefined
        }
        onClose={() => setDetailDevice(null)}
        footer={
          detailDevice ? (
            <>
              {detailDevice.clientType === 'android' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={commandingId === detailDevice.deviceId}
                  onClick={() => void handleRequestDiag(detailDevice)}
                >
                  远程拉取诊断日志
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={commandingId === detailDevice.deviceId}
                onClick={() => void handleSendNotice(detailDevice)}
              >
                推送即时提醒
              </button>
              {detailDevice.ip && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleCopyAddress(detailDevice.ip)}
                  >
                    复制来源地址
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => openBanModal(detailDevice)}
                  >
                    封禁此设备 / 地址
                  </button>
                </>
              )}
              {detailDevice.signalOnline && detailDevice.peerId && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    const pid = detailDevice.peerId!;
                    const name = detailDevice.deviceName;
                    setDetailDevice(null);
                    void handleDisconnectPeer(pid, name);
                  }}
                >
                  断开互传信令
                </button>
              )}
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setDetailDevice(null)}>
                关闭
              </button>
            </>
          ) : undefined
        }
      >
        {detailDevice && (
          <>
            {error && <div role="alert" className="notice-banner notice-banner-danger">{error}</div>}
            {notice && <div role="status" className="notice-banner notice-banner-success">{notice}</div>}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 10
              }}
            >
              {[
                ['设备显示名称', detailDevice.deviceName],
                ['终端类别', CLIENT_TYPE_LABEL[detailDevice.clientType] || detailDevice.clientType],
                ['品牌与型号', [detailDevice.brand, detailDevice.model].filter(Boolean).join(' ') || '未上报'],
                ['操作系统', detailDevice.osName || '未上报'],
                ['客户端与版本', detailDevice.appVersion ? `流匣 ${detailDevice.appVersion}（内部号 ${detailDevice.versionCode || '—'}）` : detailDevice.browserName || '网页端'],
                ['处理器架构', detailDevice.abi || '通用'],
                ['屏幕与硬件配置', [detailDevice.screenRes, detailDevice.hardwareSpec].filter(Boolean).join(' · ') || '未上报'],
                ['当前网络环境', detailDevice.networkType || '未知'],
                [
                  '设备电池状态',
                  detailDevice.batteryLevel >= 0
                    ? `${detailDevice.batteryLevel}%${detailDevice.isCharging ? '（正在充电）' : ''}`
                    : '桌面或浏览器未上报'
                ],
                ['当前所在页面', detailDevice.currentView || '活跃中'],
                ['来源网络地址', detailDevice.ip || '—'],
                ['归属省市与运营商', formatDeviceGeo(detailDevice)],
                [
                  '互传通道状态',
                  detailDevice.paired
                    ? `已配对（对方：${detailDevice.pairedWithName || '已连设备'}）`
                    : detailDevice.signalOnline
                      ? `已连局域网信令（房间 ${detailDevice.lanRoomTag || '默认'}）`
                      : '仅前台在线（未建立互传通道）'
                ],
                ['本次上线时间', formatLocalTime(detailDevice.firstSeenAt)],
                ['最近心跳时间', formatLocalTime(detailDevice.lastSeenAt)],
                ['已持续在线', formatOnlineDuration(detailDevice.onlineSec + elapsedSinceSyncSec)]
              ].map(([label, val]) => (
                <div
                  key={label}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: 'var(--adm-surface-soft)',
                    border: '1px solid var(--adm-border)',
                    display: 'grid',
                    gap: 3
                  }}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{label}</span>
                  <strong style={{ fontSize: 13, color: 'var(--adm-ink)', overflowWrap: 'anywhere' }}>{val}</strong>
                </div>
              ))}
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 14, color: 'var(--adm-ink)' }}>
                  该来源近期历史行为轨迹（{trajectory.length}）
                </strong>
                {trajLoading && <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>加载中...</span>}
              </div>

              {trajectory.length > 0 ? (
                <div className="admin-timeline">
                  {trajectory.slice(0, 15).map((item) => (
                    <div key={item.id} className="admin-timeline-item">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13, color: 'var(--adm-ink)' }}>
                          {item.actionDetail || item.path || '访问页面'}
                        </strong>
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>
                          {formatLocalTime(item.createdAt).slice(5)}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--adm-ink-2)' }}>
                        {[item.osName, item.browserName, item.appVersion ? `版本 ${item.appVersion}` : ''].filter(Boolean).join(' · ') || '真实访客事件'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                !trajLoading && (
                  <div className="admin-empty-state" style={{ padding: 18 }}>
                    暂无更多历史轨迹记录
                  </div>
                )
              )}
            </div>
          </>
        )}
      </AdminSlideDrawer>

      {/* Native <dialog> 3-mode Smart Device/IP Ban Modal */}
      <dialog
        ref={banDialogRef}
        aria-labelledby="ban-modal-title"
        onClose={() => setBanModalDevice(null)}
        style={{
          maxInlineSize: 480,
          inlineSize: 'calc(100% - 32px)',
          padding: 0,
          borderRadius: 16,
          border: '1px solid var(--adm-border)',
          background: 'var(--adm-surface)',
          color: 'var(--adm-ink)',
          boxShadow: '0 24px 60px rgba(0,0,0,.22)',
          overscrollBehavior: 'contain'
        }}
      >
        {banModalDevice && (
          <div style={{ padding: 22, display: 'grid', gap: 14 }}>
            <div>
              <h1 id="ban-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                封禁终端 · {banModalDevice.deviceName}
              </h1>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--adm-ink-2)', lineHeight: 1.55 }}>
                封禁后立即踢断其互传信令与网页实时流，并拦截官网页面、下载和接口（默认 24 小时，管理后台始终自动豁免不会被锁）。
              </p>
            </div>

            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'grid', gap: 8 }}>
              <legend style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--adm-ink-2)', marginBlockEnd: 6 }}>选择拦截范围</legend>

              {banModalDevice.deviceId && (
                <label className="switch-row" style={{ cursor: 'pointer', alignItems: 'flex-start', gap: 10 }}>
                  <input
                    type="radio"
                    name="banMode"
                    checked={banMode === 'device'}
                    onChange={() => setBanMode('device')}
                    style={{ marginBlockStart: 3 }}
                  />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>仅精准封禁此设备（推荐）</div>
                    <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                      绑定设备标识 <code className="mono">{banModalDevice.deviceId.slice(0, 14)}</code>：即使对方切 5G 或换 IPv6 仍被 403 拦截，且不误伤同 Wi-Fi 的电脑/其他手机
                    </div>
                  </div>
                </label>
              )}

              {banModalDevice.ip && (
                <label className="switch-row" style={{ cursor: 'pointer', alignItems: 'flex-start', gap: 10 }}>
                  <input
                    type="radio"
                    name="banMode"
                    checked={banMode === 'device_ip'}
                    onChange={() => setBanMode('device_ip')}
                    style={{ marginBlockStart: 3 }}
                  />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>同时封禁设备 + 当前单点 IP（{banModalDevice.ip}）</div>
                    <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                      连带拦截该出口 IP 的公开网页/下载访问（你的管理后台自动豁免不受影响）
                    </div>
                  </div>
                </label>
              )}

              {banModalDevice.ip && suggestSubnetCidr(banModalDevice.ip) && (
                <label className="switch-row" style={{ cursor: 'pointer', alignItems: 'flex-start', gap: 10 }}>
                  <input
                    type="radio"
                    name="banMode"
                    checked={banMode === 'device_cidr'}
                    onChange={() => setBanMode('device_cidr')}
                    style={{ marginBlockStart: 3 }}
                  />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      同时封禁设备 + /24 浮动网段（{suggestSubnetCidr(banModalDevice.ip)}）
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>
                      适合 4G/5G 蜂窝网络每次请求都更换末尾数字的异常访问者
                    </div>
                  </div>
                </label>
              )}
            </fieldset>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                autoFocus
                disabled={banBusy}
                onClick={() => setBanModalDevice(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={banBusy}
                onClick={() => void confirmBanDevice()}
              >
                {banBusy ? '正在下发封禁...' : '立即封禁并踢下线'}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
