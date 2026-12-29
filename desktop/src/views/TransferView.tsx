import {
  CheckCircle2,
  Download,
  FolderOpen,
  Laptop,
  Pause,
  Plus,
  RefreshCw,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatEta,
  formatSpeedBps,
  isTauriRuntime,
  tauriInvoke,
  type ActiveSessionSummary,
  type DiscoveredPeer,
  type IncomingOfferEvent,
  type LegacyFileItem,
  type SasPromptEvent,
  type TransferProgress,
  type TrustedPeer,
} from '../state/appStore';

interface TransferViewProps {
  peers: DiscoveredPeer[];
  trustedPeers: TrustedPeer[];
  activeSession: ActiveSessionSummary;
  transfers: TransferProgress[];
  legacyFiles: LegacyFileItem[];
  incomingOffer: IncomingOfferEvent | null;
  sasPrompt: SasPromptEvent | null;
  onOpenPairModal: () => void;
  onConnectPeer: (peer: DiscoveredPeer) => void;
  onDisconnect: () => void;
  onSendPaths: (paths: string[]) => void;
  onRefreshLegacyFiles: () => void;
  onDownloadLegacy: (item: LegacyFileItem) => void;
  onOfferDecision: (transferId: string, accept: boolean) => void;
  onSasDecision: (deviceId: string, accept: boolean) => void;
  onNotify: (msg: string) => void;
}

export function TransferView({
  peers,
  trustedPeers,
  activeSession,
  transfers,
  legacyFiles,
  incomingOffer,
  sasPrompt,
  onOpenPairModal,
  onConnectPeer,
  onDisconnect,
  onSendPaths,
  onRefreshLegacyFiles,
  onDownloadLegacy,
  onOfferDecision,
  onSasDecision,
  onNotify,
}: TransferViewProps) {
  const isTrusted = (deviceId: string) =>
    trustedPeers.some((p) => p.deviceId === deviceId);

  const pickFiles = async (directory: boolean) => {
    if (!isTauriRuntime()) {
      onNotify('请在桌面客户端中选择本地文件或文件夹');
      return;
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({ multiple: !directory, directory });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length > 0) onSendPaths(paths);
    } catch (e) {
      onNotify(`打开文件选择器失败：${String(e)}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {sasPrompt && (
        <div
          className="lx-card"
          style={{
            borderColor: 'var(--lx-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              首次加密配对核验 · {sasPrompt.peerName}
            </div>
            <div className="lx-section-sub">
              请确认双方屏幕显示一致的 6 位核验码：
              <strong className="tabular" style={{ color: 'var(--lx-ink)', marginLeft: 6 }}>
                {sasPrompt.sas6}
              </strong>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="lx-btn sm"
              onClick={() => onSasDecision(sasPrompt.deviceId, false)}
            >
              拒绝
            </button>
            <button
              type="button"
              className="lx-btn sm primary"
              onClick={() => onSasDecision(sasPrompt.deviceId, true)}
            >
              一致并信任
            </button>
          </div>
        </div>
      )}

      {incomingOffer && (
        <div
          className="lx-card"
          style={{
            borderColor: 'var(--lx-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              {incomingOffer.peerName} 请求发送「{incomingOffer.rootName}」
            </div>
            <div className="lx-section-sub tabular">
              共 {incomingOffer.fileCount} 项 · {formatBytes(incomingOffer.totalBytes)} · 顺序直写目标盘
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="lx-btn sm"
              onClick={() => onOfferDecision(incomingOffer.transferId, false)}
            >
              拒绝
            </button>
            <button
              type="button"
              className="lx-btn sm primary"
              onClick={() => onOfferDecision(incomingOffer.transferId, true)}
            >
              立即接收
            </button>
          </div>
        </div>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="lx-section-head">
          <h2 className="lx-section-title">附近可信设备</h2>
          {activeSession.mode !== 'none' && (
            <button type="button" className="lx-btn sm" onClick={onDisconnect}>
              断开当前连接
            </button>
          )}
        </div>

        <div className="lx-device-strip">
          {activeSession.mode === 'legacy_http' && (
            <div className="lx-device-card active" style={{ cursor: 'default' }}>
              <Smartphone size={18} strokeWidth={1.75} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  {activeSession.peerName || '安卓手机'}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    color: 'var(--lx-ink-2)',
                    marginTop: 2,
                  }}
                >
                  <span className="lx-dot" />
                  <span className="tabular">{activeSession.address} · 高速直连</span>
                </div>
              </div>
            </div>
          )}

          {peers.map((peer) => {
            const active =
              activeSession.mode === 'lan_v2' &&
              activeSession.peerDeviceId === peer.deviceId;
            const trusted = isTrusted(peer.deviceId);
            const Icon = peer.platform === 'android' ? Smartphone : Laptop;
            return (
              <button
                key={peer.deviceId}
                type="button"
                className={`lx-device-card ${active ? 'active' : ''}`}
                onClick={() => onConnectPeer(peer)}
              >
                <Icon size={18} strokeWidth={1.75} />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {peer.name}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11.5,
                      color: 'var(--lx-ink-2)',
                      marginTop: 2,
                    }}
                  >
                    <span className={`lx-dot ${active ? '' : 'idle'}`} />
                    <span>
                      {active
                        ? `已直连${activeSession.rttMs != null ? ` · ${activeSession.rttMs} ms` : ''}`
                        : trusted
                          ? '已信任 · 点击直连'
                          : '同网设备 · 点击配对'}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}

          <button
            type="button"
            className="lx-device-card"
            style={{ minWidth: 164, justifyContent: 'center', borderStyle: 'dashed' }}
            onClick={onOpenPairModal}
          >
            <Plus size={15} />
            <span style={{ fontSize: 13, fontWeight: 600 }}>配对码 / 扫码连接</span>
          </button>
        </div>
      </section>

      <section className="lx-dropzone">
        <Upload size={26} strokeWidth={1.6} style={{ color: 'var(--lx-ink-2)' }} />
        <p className="lx-drop-title">
          {activeSession.mode !== 'none'
            ? `拖拽文件或文件夹到此处，千兆直传至 ${activeSession.peerName || '对端设备'}`
            : '拖拽文件或文件夹到此处'}
        </p>
        <p className="lx-drop-sub">
          千兆直连直写目标盘，不产生临时缓存副本，0 字节云服务器流量
        </p>
        <div className="lx-drop-actions">
          <button type="button" className="lx-btn primary" onClick={() => void pickFiles(false)}>
            选择文件
          </button>
          <button type="button" className="lx-btn" onClick={() => void pickFiles(true)}>
            选择文件夹
          </button>
          <button
            type="button"
            className="lx-btn"
            onClick={() => void tauriInvoke('open_save_dir').catch(() => {})}
          >
            <FolderOpen size={14} /> 打开接收目录
          </button>
        </div>
      </section>

      {activeSession.mode === 'legacy_http' && (
        <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="lx-section-head">
            <div>
              <h3 className="lx-section-title">手机已共享文件（高速直写本机固态盘）</h3>
              <p className="lx-section-sub">支持 HTTP 206 断点续传与 4 MB 顺序直写，绕开浏览器限速</p>
            </div>
            <button type="button" className="lx-btn sm" onClick={onRefreshLegacyFiles}>
              <RefreshCw size={13} /> 刷新列表
            </button>
          </div>
          {legacyFiles.length === 0 ? (
            <p className="lx-section-sub">手机端暂未勾选待分享文件；你也可以直接拖入电脑文件上传到手机。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {legacyFiles.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--lx-surface-tile)',
                    border: '1px solid var(--lx-border)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{item.name}</div>
                    <div className="lx-section-sub tabular">{formatBytes(item.sizeBytes)}</div>
                  </div>
                  <button
                    type="button"
                    className="lx-btn sm primary"
                    onClick={() => onDownloadLegacy(item)}
                  >
                    <Download size={13} /> 千兆下载
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {transfers.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 className="lx-section-title">实时传输队列</h3>
          {transfers.map((tx) => {
            const pct =
              tx.totalBytes > 0
                ? Math.min(100, Math.round((tx.bytesDone / tx.totalBytes) * 100))
                : tx.status === 'completed'
                  ? 100
                  : 0;
            const isActive = tx.status === 'transferring';
            const isDone = tx.status === 'completed';
            const isFail = tx.status === 'failed';
            return (
              <div key={tx.transferId} className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="lx-section-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    {isDone && (
                      <CheckCircle2 size={15} style={{ color: 'var(--lx-success)', flexShrink: 0 }} />
                    )}
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {tx.direction === 'receive' ? '接收 · ' : '发送 · '}
                      {tx.fileName}
                    </span>
                    <span className="lx-section-sub tabular">({formatBytes(tx.totalBytes)})</span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                    {isActive && (
                      <span className="tabular" style={{ fontSize: 12.5, fontWeight: 700 }}>
                        {formatSpeedBps(tx.speedBps)} · {pct}%
                      </span>
                    )}
                    {isDone && <span className="lx-badge success">已完成 · 校验一致</span>}
                    {isFail && <span className="lx-badge danger">{tx.error || '传输失败'}</span>}
                    {tx.status === 'paused' && <span className="lx-badge">已暂停（已存 64 MB 断点）</span>}
                    {tx.status === 'cancelled' && <span className="lx-badge">已取消</span>}

                    {isActive && !tx.transferId.startsWith('legacy-') && (
                      <>
                        <button
                          type="button"
                          className="lx-icon-btn"
                          title="暂停（保留断点）"
                          onClick={() =>
                            void tauriInvoke('pause_transfer', { transferId: tx.transferId }).catch(() => {})
                          }
                        >
                          <Pause size={13} />
                        </button>
                        <button
                          type="button"
                          className="lx-icon-btn"
                          title="取消并清理临时分片"
                          onClick={() =>
                            void tauriInvoke('cancel_transfer', { transferId: tx.transferId }).catch(() => {})
                          }
                        >
                          <X size={13} />
                        </button>
                      </>
                    )}
                    {isDone && tx.savedPath && (
                      <button
                        type="button"
                        className="lx-btn sm"
                        onClick={() =>
                          void tauriInvoke('reveal_in_explorer', { path: tx.savedPath }).catch(() => {})
                        }
                      >
                        定位文件
                      </button>
                    )}
                  </div>
                </div>

                <div className="lx-progress-track">
                  <div
                    className={`lx-progress-fill ${isDone ? 'done' : isFail ? 'error' : ''}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="lx-section-head">
                  <span className="lx-section-sub">
                    顺序直写护盘 · 硬件 SHA-256 校验 · 零临时副本
                  </span>
                  {isActive && (
                    <span className="lx-section-sub tabular">剩余 {formatEta(tx.etaSecs)}</span>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
