import { useState } from 'react';
import { Check, FolderOpen, Gauge, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import {
  LIUXIA_THEME_PRESETS,
  type ColorMode,
  type ThemePresetKey,
} from '../theme/themeTokens';
import {
  formatBytes,
  isTauriRuntime,
  tauriInvoke,
  type AppConfig,
  type LanDiagnosticsReport,
  type OrphanPart,
  type ReleaseCheckResult,
  type SpeedtestSummary,
  type TrustedPeer,
} from '../state/appStore';

interface SettingsViewProps {
  config: AppConfig;
  trustedPeers: TrustedPeer[];
  portableMode: boolean;
  appVersion: string;
  onSaveConfig: (next: AppConfig) => void;
  onTrustedUpdated: (list: TrustedPeer[]) => void;
  onToggleMini: (show: boolean) => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  config,
  trustedPeers,
  portableMode,
  appVersion,
  onSaveConfig,
  onTrustedUpdated,
  onToggleMini,
  onNotify,
}: SettingsViewProps) {
  const [diag, setDiag] = useState<LanDiagnosticsReport | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [speed, setSpeed] = useState<SpeedtestSummary | null>(null);
  const [speedBusy, setSpeedBusy] = useState(false);
  const [orphans, setOrphans] = useState<OrphanPart[] | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<ReleaseCheckResult | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);

  const patch = (partial: Partial<AppConfig>) => {
    onSaveConfig({ ...config, ...partial });
  };

  const pickSaveDir = async () => {
    if (!isTauriRuntime()) return;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === 'string') patch({ saveDir: dir });
  };

  const runDiagnostics = async () => {
    setDiagBusy(true);
    try {
      const report = await tauriInvoke<LanDiagnosticsReport>('run_lan_diagnostics_cmd');
      setDiag(report);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setDiagBusy(false);
    }
  };

  const addFirewall = async () => {
    try {
      await tauriInvoke('add_firewall_rule_elevated');
      onNotify('已提交本地局域网防火墙放行规则，稍后可重新体检确认');
    } catch (e) {
      onNotify(String(e));
    }
  };

  const runSpeedtest = async () => {
    setSpeedBusy(true);
    try {
      const res = await tauriInvoke<SpeedtestSummary>('run_lan_speedtest', { mb: 64 });
      setSpeed(res);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setSpeedBusy(false);
    }
  };

  const scanOrphans = async () => {
    try {
      const list = await tauriInvoke<OrphanPart[]>('scan_orphan_parts_cmd', { olderThanDays: 7 });
      setOrphans(list);
      if (list.length === 0) onNotify('未发现超 7 天未完成残留分片，目录非常干净');
    } catch (e) {
      onNotify(String(e));
    }
  };

  const cleanOrphans = async () => {
    if (!orphans || orphans.length === 0) return;
    try {
      const count = await tauriInvoke<number>('cleanup_orphan_parts', {
        paths: orphans.map((o) => o.path),
      });
      setOrphans([]);
      onNotify(`已清理 ${count} 个未完成残留文件`);
    } catch (e) {
      onNotify(String(e));
    }
  };

  const checkRelease = async () => {
    setReleaseBusy(true);
    try {
      const res = await tauriInvoke<ReleaseCheckResult>('check_github_release');
      setReleaseInfo(res);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setReleaseBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 className="lx-section-title">外观与 10 套高定主题</h2>
        <div className="lx-swatch-grid">
          {LIUXIA_THEME_PRESETS.map((preset) => {
            const active = config.themePreset === preset.key;
            return (
              <button
                key={preset.key}
                type="button"
                className={`lx-swatch-btn ${active ? 'active' : ''}`}
                title={`${preset.label} · ${preset.tagline}`}
                onClick={() => patch({ themePreset: preset.key as ThemePresetKey })}
              >
                <span className="lx-swatch-circle" style={{ background: preset.swatch }}>
                  {active && <Check size={14} strokeWidth={2.6} />}
                </span>
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label style={{ fontSize: 12.5, color: 'var(--lx-ink-2)', display: 'flex', alignItems: 'center', gap: 8 }}>
            自定义主题色
            <input
              type="color"
              value={config.customAccentHex}
              onChange={(e) =>
                patch({ themePreset: 'custom', customAccentHex: e.target.value })
              }
              style={{ width: 28, height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
            />
          </label>
          <div className="lx-segmented" style={{ flex: 1 }}>
            {(
              [
                ['light', '浅色'],
                ['dark', '深色'],
                ['system', '跟随系统'],
              ] as Array<[ColorMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={config.colorMode === m ? 'active' : ''}
                onClick={() => patch({ colorMode: m })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Windows 11 云母材质（Mica）</div>
            <div className="lx-section-sub">Windows 10 自动回退陶瓷浅色/曜石深色，无额外显卡负担</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.micaEnabled}
            className="lx-toggle"
            onClick={() => patch({ micaEnabled: !config.micaEnabled })}
          />
        </div>
      </section>

      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h2 className="lx-section-title" style={{ marginBottom: 4 }}>
          内存与固态硬盘保护
        </h2>

        <div className="lx-setting-row">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>接收保存目录（建议优先选非系统数据盘）</div>
            <div className="lx-section-sub tabular">{config.saveDir}</div>
          </div>
          <button type="button" className="lx-btn sm" onClick={() => void pickSaveDir()}>
            <FolderOpen size={13} /> 更改目录
          </button>
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>顺序直写合并块大小</div>
            <div className="lx-section-sub">预分配空间 + 大块顺序刷盘，杜绝小包随机写与 Temp 双倍拷贝</div>
          </div>
          <div className="lx-segmented" style={{ width: 140, gridTemplateColumns: '1fr 1fr' }}>
            {[2, 4].map((mb) => (
              <button
                key={mb}
                type="button"
                className={config.writeBufferMb === mb ? 'active' : ''}
                onClick={() => patch({ writeBufferMb: mb })}
              >
                {mb} MB
              </button>
            ))}
          </div>
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>关闭窗口销毁界面（托盘仅占 ~10 MB）</div>
            <div className="lx-section-sub">点击右上角关闭时彻底销毁 WebView2，仅留纯 Rust 引擎监听局域网</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.closeToTray}
            className="lx-toggle"
            onClick={() => patch({ closeToTray: !config.closeToTray })}
          />
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>迷你悬浮投递小窗（280×120）</div>
            <div className="lx-section-sub">默认关闭；开启后置顶在桌面角落，文件一拖即传</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.miniWindowEnabled}
            className="lx-toggle"
            onClick={() => onToggleMini(!config.miniWindowEnabled)}
          />
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>开机自动启动</div>
            <div className="lx-section-sub">默认关闭；仅在你主动打开时写入当前用户启动项，绝不安装后台服务</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.autostart}
            className="lx-toggle"
            onClick={() => patch({ autostart: !config.autostart })}
          />
        </div>

        <div className="lx-setting-row">
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>未完成传输残留检查（.liuxia.part）</div>
            <div className="lx-section-sub">
              {orphans === null
                ? '仅扫描超过 7 天的意外断电残留分片，绝不静默删文件'
                : orphans.length === 0
                  ? '当前无超 7 天未完成残留'
                  : `发现 ${orphans.length} 个残留文件，共 ${formatBytes(orphans.reduce((s, o) => s + o.sizeBytes, 0))}`}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="lx-btn sm" onClick={() => void scanOrphans()}>
              扫描残留
            </button>
            {orphans && orphans.length > 0 && (
              <button type="button" className="lx-btn sm danger" onClick={() => void cleanOrphans()}>
                <Trash2 size={12} /> 一键清理
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="lx-section-head">
          <h2 className="lx-section-title">局域网与防火墙体检</h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="lx-btn sm" disabled={speedBusy} onClick={() => void runSpeedtest()}>
              <Gauge size={13} /> {speedBusy ? '测速中…' : '纯内存千兆测速'}
            </button>
            <button type="button" className="lx-btn sm primary" disabled={diagBusy} onClick={() => void runDiagnostics()}>
              <RefreshCw size={13} /> {diagBusy ? '检测中…' : '一键检测局域网与防火墙'}
            </button>
          </div>
        </div>

        {speed && (
          <div className="lx-badge success tabular" style={{ alignSelf: 'flex-start', padding: '5px 10px' }}>
            纯内存实测：{speed.mbPerSec.toFixed(1)} MB/s（约 {speed.mbps.toFixed(0)} Mbps · 0 硬盘写入）
          </div>
        )}

        {diag && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
            <div>
              防火墙配置：<strong>{diag.firewall.profile}</strong> ·{' '}
              <span style={{ color: diag.firewall.ruleInstalled ? 'var(--lx-success)' : 'var(--lx-warn)' }}>
                {diag.firewall.ruleInstalled ? '已添加本地子网放行规则' : '未添加入站规则'}
              </span>
            </div>
            {diag.nics.map((n) => (
              <div key={n.ip} className="lx-section-sub tabular">
                {n.name} · {n.ip} · {n.linkSpeedMbps > 0 ? `${n.linkSpeedMbps} Mbps` : '速率未知'}
              </div>
            ))}
            {diag.tips.map((t, i) => (
              <div key={i} className="lx-section-sub">
                · {t}
              </div>
            ))}
            {!diag.firewall.ruleInstalled && (
              <button
                type="button"
                className="lx-btn sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => void addFirewall()}
              >
                <ShieldAlert size={13} /> 一键添加局域网放行规则（需管理员授权）
              </button>
            )}
          </div>
        )}
      </section>

      {trustedPeers.length > 0 && (
        <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 className="lx-section-title">已信任设备（TOFU 证书绑定）</h2>
          {trustedPeers.map((peer) => (
            <div key={peer.deviceId} className="lx-setting-row">
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{peer.displayName}</div>
                <div className="lx-section-sub tabular">指纹 {peer.certSha256.slice(0, 16)}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={peer.autoAccept}
                    onChange={(e) =>
                      void tauriInvoke<TrustedPeer[]>('update_trusted_peer', {
                        deviceId: peer.deviceId,
                        autoAccept: e.target.checked,
                        syncClipboard: peer.syncClipboard,
                      })
                        .then(onTrustedUpdated)
                        .catch((err) => onNotify(String(err)))
                    }
                  />
                  免确认接收
                </label>
                <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={peer.syncClipboard}
                    onChange={(e) =>
                      void tauriInvoke<TrustedPeer[]>('update_trusted_peer', {
                        deviceId: peer.deviceId,
                        autoAccept: peer.autoAccept,
                        syncClipboard: e.target.checked,
                      })
                        .then(onTrustedUpdated)
                        .catch((err) => onNotify(String(err)))
                    }
                  />
                  同步剪贴板
                </label>
                <button
                  type="button"
                  className="lx-btn sm danger"
                  onClick={() =>
                    void tauriInvoke<TrustedPeer[]>('revoke_trusted_peer', {
                      deviceId: peer.deviceId,
                    })
                      .then(onTrustedUpdated)
                      .catch((err) => onNotify(String(err)))
                  }
                >
                  撤销信任
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="lx-card lx-section-head">
        <div>
          <div style={{ fontSize: 13, fontWeight: 700 }}>
            流匣桌面端 v{appVersion} · {portableMode ? '绿色便携版' : '标准安装版'}
          </div>
          <div className="lx-section-sub">
            {releaseInfo ? releaseInfo.summary : '平时 0 后台外网请求，仅在你手动点击时检查新版本'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {releaseInfo?.hasUpdate && (
            <button
              type="button"
              className="lx-btn sm primary"
              onClick={() => {
                void import('@tauri-apps/plugin-opener')
                  .then(({ openUrl }) => openUrl(releaseInfo.releaseUrl))
                  .catch(() => window.open(releaseInfo.releaseUrl, '_blank', 'noopener,noreferrer'));
              }}
            >
              前往下载新版
            </button>
          )}
          <button type="button" className="lx-btn sm" disabled={releaseBusy} onClick={() => void checkRelease()}>
            {releaseBusy ? '检查中…' : '检查桌面端新版本'}
          </button>
        </div>
      </section>
    </div>
  );
}
