import { useState } from 'react';
import { Copy, ExternalLink, RefreshCw, Send, Trash2 } from 'lucide-react';
import {
  tauriInvoke,
  type ActiveSessionSummary,
  type ClipEntry,
} from '../state/appStore';

interface ClipboardViewProps {
  activeSession: ActiveSessionSummary;
  entries: ClipEntry[];
  autoSync: boolean;
  onToggleAutoSync: (next: boolean) => void;
  onEntriesUpdated: (entries: ClipEntry[]) => void;
  onNotify: (msg: string) => void;
}

function extractHttpUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s]+/i);
  return m ? m[0] : null;
}

export function ClipboardView({
  activeSession,
  entries,
  autoSync,
  onToggleAutoSync,
  onEntriesUpdated,
  onNotify,
}: ClipboardViewProps) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const sendCurrentOsClip = async () => {
    setBusy(true);
    try {
      await tauriInvoke('send_current_clipboard');
      onNotify('已发送电脑当前剪贴板内容');
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  };

  const sendDraft = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      await tauriInvoke('send_clipboard_text', { text: draft });
      setDraft('');
      onNotify('已通过纯局域网发送文本');
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pullLegacy = async () => {
    try {
      const list = await tauriInvoke<ClipEntry[]>('sync_legacy_clipboard');
      onEntriesUpdated(list);
      onNotify('已刷新手机端剪贴板');
    } catch (e) {
      onNotify(String(e));
    }
  };

  const copyEntry = async (text: string) => {
    try {
      await tauriInvoke('copy_clipboard_entry', { text });
      onNotify('已复制到电脑剪贴板');
    } catch {
      await navigator.clipboard?.writeText(text).catch(() => {});
      onNotify('已复制到电脑剪贴板');
    }
  };

  const openExternal = async (url: string) => {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="lx-section-head">
          <div>
            <h2 className="lx-section-title">纯内网双向剪切板</h2>
            <p className="lx-section-sub">
              {activeSession.mode !== 'none'
                ? `已连接 ${activeSession.peerName} · 0 字节云流量 · 仅存内存不落盘`
                : '请先在「千兆快传」页连接局域网设备；历史仅存内存，退出即清'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {activeSession.mode === 'legacy_http' && (
              <button type="button" className="lx-btn sm" onClick={() => void pullLegacy()}>
                <RefreshCw size={13} /> 拉取手机记录
              </button>
            )}
            <button
              type="button"
              className="lx-btn sm primary"
              disabled={busy}
              onClick={() => void sendCurrentOsClip()}
            >
              <Send size={13} /> 一键发送电脑当前剪贴板
            </button>
          </div>
        </div>

        <div className="lx-setting-row" style={{ paddingTop: 6 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>自动同步本机剪贴板（托盘待机期生效）</div>
            <div className="lx-section-sub">
              默认关闭；开启后自动跳过密码管理器隐私内容，关闭时绝不静默覆盖本机剪贴板
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-label="自动同步本机剪贴板"
            className="lx-toggle"
            onClick={() => onToggleAutoSync(!autoSync)}
          />
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="lx-input"
            placeholder="输入文字或链接直接发到对端设备（支持 Ctrl+V 快捷发送）"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendDraft();
              }
            }}
          />
          <button
            type="button"
            className="lx-btn primary"
            disabled={busy || !draft.trim()}
            onClick={() => void sendDraft()}
          >
            发送
          </button>
        </div>
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="lx-section-head">
          <h3 className="lx-section-title">本次会话记录（{entries.length}/30）</h3>
          {entries.length > 0 && (
            <button
              type="button"
              className="lx-btn sm"
              onClick={() => void tauriInvoke('clear_clipboard').catch(() => {})}
            >
              <Trash2 size={13} /> 清空内存记录
            </button>
          )}
        </div>

        {entries.length === 0 ? (
          <div className="lx-card" style={{ textAlign: 'center', padding: '28px 16px' }}>
            <p className="lx-section-sub">暂无剪贴板同步记录</p>
          </div>
        ) : (
          entries.map((entry) => {
            const url = extractHttpUrl(entry.text);
            return (
              <div
                key={entry.id}
                className="lx-card"
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <div className="lx-section-head">
                  <span className="lx-badge">{entry.sender}</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {url && (
                      <button
                        type="button"
                        className="lx-btn sm"
                        onClick={() => void openExternal(url)}
                      >
                        <ExternalLink size={12} /> 打开链接
                      </button>
                    )}
                    <button
                      type="button"
                      className="lx-btn sm"
                      onClick={() => void copyEntry(entry.text)}
                    >
                      <Copy size={12} /> 复制
                    </button>
                  </div>
                </div>
                <pre
                  style={{
                    margin: 0,
                    fontFamily: 'inherit',
                    fontSize: 13,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    userSelect: 'text',
                    color: 'var(--lx-ink)',
                  }}
                >
                  {entry.text}
                </pre>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
