import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, FileKey2, ShieldCheck, XCircle } from 'lucide-react';
import {
  formatBytes,
  isTauriRuntime,
  tauriInvoke,
  type Sha256Result,
  type VaultDecryptResult,
  type VaultEncryptResult,
  type VaultProgressEvent,
} from '../state/appStore';

interface VaultVerifyViewProps {
  vaultProgress: VaultProgressEvent | null;
  droppedVaultPath: string | null;
  onConsumeDroppedPath: () => void;
  onNotify: (msg: string) => void;
}

export function VaultVerifyView({
  vaultProgress,
  droppedVaultPath,
  onConsumeDroppedPath,
  onNotify,
}: VaultVerifyViewProps) {
  const [vaultPath, setVaultPath] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultResult, setVaultResult] = useState('');

  const [hashPath, setHashPath] = useState('');
  const [hashBusy, setHashBusy] = useState(false);
  const [hashRes, setHashRes] = useState<Sha256Result | null>(null);
  const [expectedHash, setExpectedHash] = useState('');

  useEffect(() => {
    if (droppedVaultPath) {
      setVaultPath(droppedVaultPath);
      onConsumeDroppedPath();
    }
  }, [droppedVaultPath, onConsumeDroppedPath]);

  const pickFile = async (setter: (p: string) => void) => {
    if (!isTauriRuntime()) {
      onNotify('请在桌面端选择本地文件');
      return;
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ multiple: false, directory: false });
    if (typeof selected === 'string') setter(selected);
  };

  const isLxvaultFile = vaultPath.toLowerCase().endsWith('.lxvault');

  const runVault = async () => {
    if (!vaultPath || !password) {
      onNotify('请先选择文件并输入加密/解密口令');
      return;
    }
    setVaultBusy(true);
    setVaultResult('');
    try {
      if (isLxvaultFile) {
        const res = await tauriInvoke<VaultDecryptResult>('vault_decrypt_file', {
          src: vaultPath,
          dstDir: null,
          password,
        });
        setVaultResult(`解密完成：${res.outputPath}（原文件 ${res.meta.fileName}）`);
        onNotify('离线保险箱解密完成');
      } else {
        const res = await tauriInvoke<VaultEncryptResult>('vault_encrypt_file', {
          src: vaultPath,
          dst: null,
          password,
        });
        setVaultResult(`加密完成：${res.outputPath}（${formatBytes(res.bytesWritten)}）`);
        onNotify('离线保险箱流式加密完成');
      }
    } catch (e) {
      setVaultResult(`失败：${String(e)}`);
    } finally {
      setVaultBusy(false);
    }
  };

  const runSha256 = async (target?: string) => {
    const p = target || hashPath;
    if (!p) return;
    setHashBusy(true);
    try {
      const res = await tauriInvoke<Sha256Result>('verify_file_sha256', { path: p });
      setHashRes(res);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setHashBusy(false);
    }
  };

  const cleanExpected = expectedHash.trim().toLowerCase();
  const hashMatch =
    hashRes && cleanExpected.length > 0
      ? hashRes.sha256.toLowerCase() === cleanExpected
      : null;

  const progressPct =
    vaultProgress && vaultProgress.totalBytes > 0
      ? Math.min(100, Math.round((vaultProgress.doneBytes / vaultProgress.totalBytes) * 100))
      : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <h2 className="lx-section-title">离线保险箱 (.lxvault)</h2>
          <p className="lx-section-sub">
            AES-256-GCM 64 KB 恒定内存流式加密（PBKDF2 20 万次），与安卓端和网页端 100% 字节级互通
          </p>
        </div>

        <div
          style={{
            border: '1.5px dashed var(--lx-border-strong)',
            borderRadius: 10,
            padding: '16px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            background: 'var(--lx-surface-tile)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <FileKey2 size={18} style={{ color: 'var(--lx-ink-2)', flexShrink: 0 }} />
            <span
              style={{
                fontSize: 12.5,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {vaultPath || '拖入文件加密，或拖入 .lxvault 解密'}
            </span>
          </div>
          <button type="button" className="lx-btn sm" onClick={() => void pickFile(setVaultPath)}>
            选择文件
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <input
              className="lx-input"
              type={showPwd ? 'text' : 'password'}
              placeholder="请输入加密或解密口令"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ paddingRight: 36 }}
            />
            <button
              type="button"
              aria-label={showPwd ? '隐藏口令' : '显示口令'}
              onClick={() => setShowPwd((v) => !v)}
              style={{
                position: 'absolute',
                right: 6,
                top: 4,
                width: 28,
                height: 28,
                border: 'none',
                background: 'transparent',
                color: 'var(--lx-ink-3)',
                cursor: 'pointer',
              }}
            >
              {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <button
            type="button"
            className="lx-btn primary"
            disabled={vaultBusy || !vaultPath || !password}
            onClick={() => void runVault()}
          >
            {vaultBusy
              ? '处理中…'
              : isLxvaultFile
                ? '本地流式解密'
                : '本地流式加密'}
          </button>
        </div>

        {vaultBusy && vaultProgress && (
          <div className="lx-progress-track">
            <div className="lx-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        )}

        {vaultResult && (
          <div
            style={{
              fontSize: 12,
              padding: '8px 10px',
              borderRadius: 8,
              background: vaultResult.startsWith('失败')
                ? 'var(--lx-danger-soft)'
                : 'var(--lx-success-soft)',
              color: vaultResult.startsWith('失败')
                ? 'var(--lx-danger)'
                : 'var(--lx-success)',
              userSelect: 'text',
            }}
          >
            {vaultResult}
          </div>
        )}
      </section>

      <section className="lx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="lx-section-head">
          <div>
            <h2 className="lx-section-title">文件完整性校验 (SHA-256)</h2>
            <p className="lx-section-sub">硬件加速流式计算，不占内存，适合校验大体积安装包与备份</p>
          </div>
          <button
            type="button"
            className="lx-btn sm"
            disabled={hashBusy}
            onClick={() =>
              void pickFile((p) => {
                setHashPath(p);
                void runSha256(p);
              })
            }
          >
            <ShieldCheck size={13} /> 选择文件并校验
          </button>
        </div>

        {hashRes && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              background: 'var(--lx-surface-tile)',
              border: '1px solid var(--lx-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div className="lx-section-head">
              <span className="lx-section-sub tabular">
                {formatBytes(hashRes.fileSize)} · 耗时 {(hashRes.elapsedMs / 1000).toFixed(2)} 秒
              </span>
              {hashMatch === true && (
                <span className="lx-badge success">
                  <CheckCircle2 size={12} /> 校验完全一致
                </span>
              )}
              {hashMatch === false && (
                <span className="lx-badge danger">
                  <XCircle size={12} /> 哈希不匹配
                </span>
              )}
            </div>
            <div
              className="tabular"
              style={{ fontSize: 12, wordBreak: 'break-all', userSelect: 'text' }}
            >
              {hashRes.sha256}
            </div>
          </div>
        )}

        <input
          className="lx-input tabular"
          placeholder="可选：粘贴官方或发送方 SHA-256 哈希值进行即时一致性比对"
          value={expectedHash}
          onChange={(e) => setExpectedHash(e.target.value)}
        />
      </section>
    </div>
  );
}
