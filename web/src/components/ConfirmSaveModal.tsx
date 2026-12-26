import { useEffect, useRef } from 'react';
import type { FileOffer } from '../protocol/transferClient';
import { formatBytes } from '../protocol/filename';
import { IconFolder, IconShield } from './Icons';

interface ConfirmSaveModalProps {
  offer: FileOffer | null;
  saveLocationLabel: string;
  canPickDirectory: boolean;
  onPickDirectory: () => void;
  onAccept: () => void;
  onAcceptLanTurbo?: () => void;
  onReject: () => void;
}

export function ConfirmSaveModal({
  offer,
  saveLocationLabel,
  canPickDirectory,
  onPickDirectory,
  onAccept,
  onAcceptLanTurbo,
  onReject
}: ConfirmSaveModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (offer && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!offer && el.open) {
      el.close();
    }
  }, [offer]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="confirm-save-title"
      onCancel={(e) => {
        e.preventDefault();
        onReject();
      }}
    >
      {offer && (
        <>
          <div className="modal-header">
            <h1 id="confirm-save-title" style={{ fontSize: 19 }}>
              确认接收并保存文件
            </h1>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
              来自「{offer.senderName}」· 共 {offer.items.length} 个文件，总计 {formatBytes(offer.totalSize)}
            </p>
          </div>

          <div className="modal-body">
            <div style={{ display: 'grid', gap: 8 }}>
              {offer.items.map((item) => (
                <div key={item.fileId} className="transfer-row">
                  <span style={{ fontWeight: 500, wordBreak: 'break-all' }}>{item.name}</span>
                  <span style={{ color: 'var(--ink-tertiary)', whiteSpace: 'nowrap' }}>
                    {formatBytes(item.size)}
                  </span>
                </div>
              ))}
            </div>

            <div className="switch-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minInlineSize: 0 }}>
                <IconFolder />
                <div style={{ minInlineSize: 0 }}>
                  <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>保存位置</div>
                  <div style={{ fontWeight: 500, wordBreak: 'break-all' }}>{saveLocationLabel}</div>
                </div>
              </div>
              {canPickDirectory && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onPickDirectory}>
                  更改位置
                </button>
              )}
            </div>

            {offer.lanWorkbenchUrl && (
              <div className="notice-banner notice-banner-success">
                已自动就绪千兆原生内网直连通道：点击下方「极速千兆保存」将绕过浏览器加密分片限速，直接调用系统原生千兆通道高速落盘（50~100+ MB/s · 0 服务器流量）。
              </div>
            )}

            {offer.totalSize >= 150 * 1024 * 1024 && !offer.lanWorkbenchUrl && canPickDirectory && !saveLocationLabel.startsWith('自定义目录') && (
              <div className="notice-banner notice-warning">
                本次接收大文件（{formatBytes(offer.totalSize)}），强烈建议先点上方「更改位置」指定保存文件夹，开启硬盘流式直写（0 内存占用、彻底防截断）。
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ink-tertiary)' }}>
              <IconShield size={15} />
              <span>接收完成后自动校验体积与 SHA-256 完整性，且文件全程不落盘服务器</span>
            </div>
          </div>

          <div className="modal-footer" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" autoFocus={!offer.lanWorkbenchUrl} onClick={onReject}>
              拒绝接收
            </button>
            {offer.lanWorkbenchUrl ? (
              <>
                <button type="button" className="btn btn-secondary" onClick={onAccept}>
                  普通网页接收
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  autoFocus
                  onClick={() => {
                    // Open synchronously inside user click BEFORE React unmounts the dialog (fixes React 19 anchor abort!)
                    const win = window.open(offer.lanWorkbenchUrl, '_blank', 'noopener,noreferrer');
                    if (win) {
                      onAcceptLanTurbo?.();
                    }
                  }}
                >
                  极速千兆保存（推荐）
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-primary" onClick={onAccept}>
                确认保存
              </button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
