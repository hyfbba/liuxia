import { Maximize2, Upload, X } from 'lucide-react';
import {
  formatSpeedBps,
  isTauriRuntime,
  tauriInvoke,
  type ActiveSessionSummary,
  type TransferProgress,
} from '../state/appStore';

interface MiniDropViewProps {
  activeSession: ActiveSessionSummary;
  latestTransfer: TransferProgress | null;
  notice?: string | null;
  onSendPaths: (paths: string[]) => void;
}

export function MiniDropView({
  activeSession,
  latestTransfer,
  notice,
  onSendPaths,
}: MiniDropViewProps) {
  const pickQuickFile = async () => {
    if (!isTauriRuntime()) return;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length > 0) onSendPaths(paths);
  };

  const pct =
    latestTransfer && latestTransfer.totalBytes > 0
      ? Math.min(100, Math.round((latestTransfer.bytesDone / latestTransfer.totalBytes) * 100))
      : 0;

  return (
    <div className="lx-mini-shell">
      <div
        data-tauri-drag-region
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className={`lx-dot ${activeSession.mode !== 'none' ? '' : 'idle'}`} />
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            流匣速传 → {activeSession.peerName || '等待连接'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="lx-icon-btn"
            style={{ width: 22, height: 22 }}
            title="展开主窗口"
            onClick={() => void tauriInvoke('show_main_window').catch(() => {})}
          >
            <Maximize2 size={11} />
          </button>
          <button
            type="button"
            className="lx-icon-btn"
            style={{ width: 22, height: 22 }}
            title="关闭悬浮小窗"
            onClick={() => void tauriInvoke('toggle_mini_window', { show: false }).catch(() => {})}
          >
            <X size={11} />
          </button>
        </div>
      </div>

      <button type="button" className="lx-mini-drop" onClick={() => void pickQuickFile()}>
        <Upload size={14} />
        <span>拖入文件即可秒传</span>
      </button>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div className="lx-progress-track" style={{ height: 4 }}>
          <div className="lx-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <div
          className="tabular"
          style={{
            fontSize: 10.5,
            color: notice ? 'var(--lx-ink)' : 'var(--lx-ink-3)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {notice
            ? notice
            : latestTransfer && latestTransfer.status === 'transferring'
              ? `${formatSpeedBps(latestTransfer.speedBps)} · ${pct}%`
              : '千兆局域网直写 · 零云流量'}
        </div>
      </div>
    </div>
  );
}
