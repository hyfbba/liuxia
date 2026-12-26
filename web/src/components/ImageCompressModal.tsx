import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../protocol/filename';
import { FileDropInput } from './FileDropInput';
import { IconCheck, IconDownload, IconShield, IconTransfer } from './Icons';

type ExportFormat = 'image/jpeg' | 'image/webp' | 'image/png';

interface ImageCompressModalProps {
  open: boolean;
  connected: boolean;
  onClose: () => void;
  onSendFile?: (file: File) => void;
}

const MAX_SIDE_OPTIONS = [
  { label: '保持原尺寸', value: 0 },
  { label: '2560px 高清', value: 2560 },
  { label: '1920px 标准', value: 1920 },
  { label: '1280px 轻量', value: 1280 }
];

export function ImageCompressModal({
  open,
  connected,
  onClose,
  onSendFile
}: ImageCompressModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [format, setFormat] = useState<ExportFormat>('image/jpeg');
  const [maxSide, setMaxSide] = useState<number>(1920);
  const [quality, setQuality] = useState<number>(0.82);
  const [previewSize, setPreviewSize] = useState<number | null>(null);
  const [outDims, setOutDims] = useState<{ w: number; h: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!sourceFile) {
      setImageEl(null);
      setPreviewSize(null);
      setOutDims(null);
      setError('');
      return;
    }
    const url = URL.createObjectURL(sourceFile);
    let active = true;
    const img = new Image();
    img.onload = () => {
      if (!active) {
        URL.revokeObjectURL(url);
        return;
      }
      setImageEl(img);
      setError('');
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (!active) return;
      setImageEl(null);
      setError('无法解码该图片格式（如苹果 HEIC 请先在手机端处理或转为 JPG/PNG）');
    };
    img.src = url;
    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [sourceFile]);

  const buildOutputFile = async (): Promise<{ file: File; w: number; h: number } | null> => {
    if (!imageEl || !sourceFile) return null;
    let w = imageEl.naturalWidth;
    let h = imageEl.naturalHeight;
    if (maxSide > 0 && Math.max(w, h) > maxSide) {
      const ratio = maxSide / Math.max(w, h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (format === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(imageEl, 0, 0, w, h);

    const base = sourceFile.name.replace(/\.[^.]+$/, '');
    return new Promise((resolve) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          // Derive extension and MIME from actual encoded blob.type (handles Safari WebP->PNG fallback cleanly)
          const actualMime = blob.type || format;
          const ext = actualMime === 'image/webp' ? 'webp' : actualMime === 'image/png' ? 'png' : 'jpg';
          resolve({
            file: new File([blob], `${base}_净化压缩.${ext}`, { type: actualMime }),
            w,
            h
          });
        },
        format,
        format === 'image/png' ? undefined : quality
      );
    });
  };

  useEffect(() => {
    if (!imageEl || !sourceFile) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void buildOutputFile().then((res) => {
        if (cancelled) return;
        if (res) {
          setPreviewSize(res.file.size);
          setOutDims({ w: res.w, h: res.h });
        } else {
          setPreviewSize(null);
          setOutDims(null);
        }
      });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [imageEl, sourceFile, format, maxSide, quality]);

  const handleSave = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await buildOutputFile();
      if (!res) {
        setError('图片导出失败，请降低输出分辨率后重试');
        return;
      }
      const outFile = res.file;
      setPreviewSize(outFile.size);
      setOutDims({ w: res.w, h: res.h });
      const url = URL.createObjectURL(outFile);
      const a = document.createElement('a');
      a.href = url;
      a.download = outFile.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice(`已导出并清除全部 EXIF 定位信息：${outFile.name}（${formatBytes(outFile.size)}）`);
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async () => {
    if (!onSendFile) return;
    setBusy(true);
    setError('');
    try {
      const res = await buildOutputFile();
      if (!res) {
        setError('图片导出失败，请重试');
        return;
      }
      onSendFile(res.file);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const savedPct =
    sourceFile && previewSize !== null && sourceFile.size > 0
      ? Math.round((1 - previewSize / sourceFile.size) * 100)
      : null;

  return (
    <dialog
      ref={dialogRef}
      style={{ maxInlineSize: 'min(640px, calc(100dvw - 28px))' }}
      aria-labelledby="img-compress-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <IconShield />
          <h1 id="img-compress-title" style={{ fontSize: 19 }}>
            图片隐私净化与体积压缩（纯本地离线）
          </h1>
        </div>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
          一键剥离照片 GPS 定位、拍摄设备与时间等 EXIF 元数据，并按需转 JPG / WebP 压缩体积，全程零上传。
        </p>
      </div>

      <div className="modal-body">
        <FileDropInput
          label="选择本地图片（JPG / PNG / WebP）"
          hint="图片全程留在本机浏览器内存，不上传任何服务器"
          accept="image/*"
          file={sourceFile}
          onChange={(f) => {
            setSourceFile(f);
            setNotice('');
            setError('');
          }}
        />

        <div className="field">
          <label>输出格式</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {(
              [
                ['image/jpeg', 'JPEG（兼容性最好）'],
                ['image/webp', 'WebP（体积最小）'],
                ['image/png', 'PNG（保留透明通道）']
              ] as const
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                className={`btn btn-sm ${format === fmt ? 'btn-dark' : 'btn-secondary'}`}
                onClick={() => setFormat(fmt)}
              >
                {format === fmt && <IconCheck size={13} />}
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>最大边长限制</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {MAX_SIDE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`btn btn-sm ${maxSide === opt.value ? 'btn-dark' : 'btn-secondary'}`}
                onClick={() => setMaxSide(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {format !== 'image/png' && (
          <div className="field">
            <label htmlFor="compress-quality">画质参数（{Math.round(quality * 100)}%）</label>
            <input
              id="compress-quality"
              type="range"
              min={0.45}
              max={0.95}
              step={0.03}
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
            />
          </div>
        )}

        {sourceFile && previewSize !== null && (
          <div className="switch-row" style={{ background: 'var(--surface-console)' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                预计输出：{formatBytes(previewSize)}
                {outDims ? ` · ${outDims.w}×${outDims.h}` : ''}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                原图 {formatBytes(sourceFile.size)}
                {savedPct !== null && savedPct > 0
                  ? ` · 体积减小 ${savedPct}%（已清空 EXIF 定位）`
                  : ' · 已清空 EXIF 定位元数据'}
              </div>
            </div>
            {savedPct !== null && savedPct > 0 && (
              <span className="badge badge-success">-{savedPct}%</span>
            )}
          </div>
        )}

        {notice && <div className="notice-banner notice-success">{notice}</div>}
        {error && <div className="notice-banner notice-danger">{error}</div>}
      </div>

      <div className="modal-footer" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
          关闭
        </button>
        {connected && onSendFile && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={!imageEl || busy}
            onClick={() => void handleSend()}
          >
            <IconTransfer size={15} />
            <span>净化后直传对方</span>
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={!imageEl || busy}
          onClick={() => void handleSave()}
        >
          <IconDownload size={15} />
          <span>保存净化图片到本地</span>
        </button>
      </div>
    </dialog>
  );
}
