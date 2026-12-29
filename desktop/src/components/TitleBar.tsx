import { ArrowUpDown, Minus, PictureInPicture2, Square, X } from 'lucide-react';
import { tauriInvoke } from '../state/appStore';

interface TitleBarProps {
  statusText: string;
  miniOpen: boolean;
  onToggleMini: () => void;
}

export function TitleBar({ statusText, miniOpen, onToggleMini }: TitleBarProps) {
  return (
    <header className="lx-titlebar" data-tauri-drag-region>
      <div className="lx-title-left" data-tauri-drag-region>
        <span className="lx-logo-box" aria-hidden="true">
          <ArrowUpDown size={13} strokeWidth={2.2} />
        </span>
        <span className="lx-brand-name">流匣</span>
        <span className="lx-status-pill">{statusText}</span>
      </div>

      <div className="lx-window-controls">
        <button
          type="button"
          className="lx-win-btn"
          title={miniOpen ? '关闭迷你悬浮投递小窗' : '打开迷你悬浮投递小窗'}
          aria-label="切换迷你悬浮投递小窗"
          onClick={onToggleMini}
        >
          <PictureInPicture2 size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="lx-win-btn"
          title="最小化"
          aria-label="最小化"
          onClick={() => void tauriInvoke('minimize_window').catch(() => {})}
        >
          <Minus size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="lx-win-btn"
          title="最大化或还原"
          aria-label="最大化或还原"
          onClick={() => void tauriInvoke('toggle_maximize_window').catch(() => {})}
        >
          <Square size={12} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="lx-win-btn close"
          title="收起至系统托盘（释放界面内存）"
          aria-label="关闭窗口"
          onClick={() => void tauriInvoke('close_to_tray_or_exit').catch(() => {})}
        >
          <X size={14} strokeWidth={1.8} />
        </button>
      </div>
    </header>
  );
}
