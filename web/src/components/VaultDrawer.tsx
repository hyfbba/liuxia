import { useEffect, useRef, useState } from 'react';
import {
  decryptVaultBytes,
  decryptVaultStream,
  encryptVaultBytes,
  encryptVaultStream
} from '../crypto/lxvault';
import { formatBytes, sanitizeFileName } from '../protocol/filename';
import { FileDropInput } from './FileDropInput';
import { IconLock } from './Icons';

declare global {
  interface Window {
    showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
  }
}

interface VaultDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function VaultDrawer({ open, onClose }: VaultDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [mode, setMode] = useState<'decrypt' | 'encrypt'>('decrypt');
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
    if (!open) {
      setFile(null);
      setPassword('');
      setError('');
      setMessage('');
      setProgress(0);
    }
  }, [open]);

  const handleRun = async () => {
    if (!file || !password) {
      setError('请先选择文件并输入口令');
      return;
    }
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      setError('当前浏览器处于非 HTTPS 环境，Web Crypto 加密接口不可用；请通过 HTTPS 官网或本机 localhost 打开使用');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const canStreamSave = typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
      if (mode === 'decrypt') {
        let usedStream = false;
        if (canStreamSave && window.showSaveFilePicker) {
          try {
            let chosenName = '解密文件';
            const meta = await decryptVaultStream(
              file,
              password,
              async (m) => {
                chosenName = sanitizeFileName(m.fileName || '解密文件');
                const handle = await window.showSaveFilePicker!({ suggestedName: chosenName });
                chosenName = handle.name || chosenName;
                const writable = await handle.createWritable();
                return writable.getWriter() as unknown as WritableStreamDefaultWriter<Uint8Array>;
              },
              setProgress
            );
            usedStream = true;
            setMessage(`流式解密完成并校验通过：${chosenName}（${formatBytes(meta.originalSize)}）`);
          } catch (streamErr) {
            if (streamErr instanceof DOMException && streamErr.name === 'AbortError') {
              return;
            }
            if (!(streamErr instanceof DOMException && (streamErr.name === 'SecurityError' || streamErr.name === 'NotAllowedError'))) {
              throw streamErr;
            }
          }
        }
        if (!usedStream) {
          const raw = new Uint8Array(await file.arrayBuffer());
          const res = await decryptVaultBytes(raw, password, setProgress);
          const safeName = sanitizeFileName(res.meta.fileName || '解密文件');
          triggerDownload(new Blob([res.plaintext as BlobPart], { type: res.meta.mimeType }), safeName);
          setMessage(`解密完成并校验通过：${safeName}（${formatBytes(res.plaintext.byteLength)}）`);
        }
      } else {
        const safeName = sanitizeFileName(file.name);
        let usedStream = false;
        if (canStreamSave && window.showSaveFilePicker) {
          try {
            const handle = await window.showSaveFilePicker({ suggestedName: `${safeName}.lxvault` });
            const writable = await handle.createWritable();
            await encryptVaultStream(
              file,
              { fileName: safeName, mimeType: file.type || 'application/octet-stream', originalSize: file.size },
              password,
              writable.getWriter() as unknown as WritableStreamDefaultWriter<Uint8Array>,
              { onProgress: setProgress }
            );
            usedStream = true;
            setMessage(`已流式生成端到端加密包：${safeName}.lxvault（全程本地离线零落盘）`);
          } catch (streamErr) {
            if (streamErr instanceof DOMException && streamErr.name === 'AbortError') {
              return;
            }
            if (!(streamErr instanceof DOMException && (streamErr.name === 'SecurityError' || streamErr.name === 'NotAllowedError'))) {
              throw streamErr;
            }
          }
        }
        if (!usedStream) {
          const raw = new Uint8Array(await file.arrayBuffer());
          const out = await encryptVaultBytes(
            raw,
            { fileName: safeName, mimeType: file.type || 'application/octet-stream', originalSize: raw.byteLength },
            password,
            { onProgress: setProgress }
          );
          triggerDownload(new Blob([out as BlobPart], { type: 'application/octet-stream' }), `${safeName}.lxvault`);
          setMessage(`已生成端到端加密包：${safeName}.lxvault（全程本地离线完成）`);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加解密失败，请核对口令与文件完整性');
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="vault-drawer-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <IconLock />
          <h1 id="vault-drawer-title" style={{ fontSize: 19 }}>
            本地离线加解密（.lxvault）
          </h1>
        </div>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
          全部运算在当前浏览器本地离线执行，文件与口令绝不上传至任何服务器，与流匣安卓端 100% 互通。
        </p>
      </div>

      <div className="modal-body">
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'decrypt' ? 'btn-dark' : 'btn-secondary'}`}
            disabled={busy}
            onClick={() => {
              setMode('decrypt');
              setFile(null);
              setError('');
              setMessage('');
            }}
          >
            解密 .lxvault 文件
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'encrypt' ? 'btn-dark' : 'btn-secondary'}`}
            disabled={busy}
            onClick={() => {
              setMode('encrypt');
              setFile(null);
              setError('');
              setMessage('');
            }}
          >
            加密生成 .lxvault
          </button>
        </div>

        <div style={busy ? { pointerEvents: 'none', opacity: 0.6 } : undefined}>
          <FileDropInput
            id="vault-file-input"
            label={mode === 'decrypt' ? '选择收到的加密包（.lxvault）' : '选择要离线加密并保存到本地的文件'}
            hint={mode === 'decrypt' ? '解密后将直接保存到本机，全程不上传' : '加密生成后将直接保存到本机，不强制传输'}
            file={file}
            onChange={(f) => {
              if (busy) return;
              setFile(f);
              setError('');
              setMessage('');
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="vault-password-input">加密口令</label>
          <input
            id="vault-password-input"
            type="password"
            className="input"
            disabled={busy}
            placeholder="请输入双方约定的保护口令"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {busy && (
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {message && <div className="notice-banner notice-success">{message}</div>}
        {error && <div className="notice-banner notice-danger">{error}</div>}
      </div>

      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
          关闭
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={handleRun}>
          {busy ? '处理中...' : mode === 'decrypt' ? '离线解密并保存本地' : '离线加密并保存本地'}
        </button>
      </div>
    </dialog>
  );
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
}
