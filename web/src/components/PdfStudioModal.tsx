import { useEffect, useId, useRef, useState } from 'react';
import { formatBytes } from '../protocol/filename';
import { extractPdfPages, imagesToPdfBytes, inspectPdfPageCount, mergePdfBytes } from '../protocol/pdfTools';
import { FileDropInput } from './FileDropInput';
import { IconCheck, IconClose, IconDownload, IconFileText, IconLayers, IconShield, IconTransfer } from './Icons';

type PdfTab = 'merge' | 'split' | 'img2pdf' | 'stitch';

interface PdfStudioModalProps {
  open: boolean;
  onClose: () => void;
  connected?: boolean;
  onSendFile?: (file: File) => void;
}

function triggerLocalDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function normalizeImageForPdf(file: File): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  const lower = file.type.toLowerCase();
  if (lower === 'image/png' || lower === 'image/jpeg' || lower === 'image/jpg') {
    return { bytes: new Uint8Array(await file.arrayBuffer()), mime: lower, name: file.name };
  }
  // Convert WebP / BMP / GIF into high-quality JPEG via local canvas so pdf-lib embeds any browser-supported image
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`无法解析图片：${file.name}`));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器画布不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片转换失败'))), 'image/jpeg', 0.92);
    });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg', name: `${file.name}.jpg` };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function stitchImagesToPng(files: File[], direction: 'vertical' | 'horizontal', gapPx: number): Promise<Blob> {
  if (files.length < 2) throw new Error('请至少选择 2 张图片再拼接');
  const loaded: HTMLImageElement[] = [];
  const urls: string[] = [];
  try {
    for (const f of files) {
      const u = URL.createObjectURL(f);
      urls.push(u);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`无法读取图片：${f.name}`));
        el.src = u;
      });
      loaded.push(img);
    }

    const maxTargetSide = 2400;
    let canvasW = 0;
    let canvasH = 0;
    const placements: { img: HTMLImageElement; x: number; y: number; w: number; h: number }[] = [];

    if (direction === 'vertical') {
      const targetW = Math.min(
        maxTargetSide,
        Math.max(...loaded.map((i) => i.naturalWidth || i.width))
      );
      let curY = 0;
      for (let i = 0; i < loaded.length; i++) {
        const img = loaded[i];
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        const scale = targetW / Math.max(1, iw);
        const h = Math.round(ih * scale);
        placements.push({ img, x: 0, y: curY, w: targetW, h });
        curY += h + (i < loaded.length - 1 ? gapPx : 0);
      }
      canvasW = targetW;
      canvasH = curY;
    } else {
      const targetH = Math.min(
        maxTargetSide,
        Math.max(...loaded.map((i) => i.naturalHeight || i.height))
      );
      let curX = 0;
      for (let i = 0; i < loaded.length; i++) {
        const img = loaded[i];
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        const scale = targetH / Math.max(1, ih);
        const w = Math.round(iw * scale);
        placements.push({ img, x: curX, y: 0, w, h: targetH });
        curX += w + (i < loaded.length - 1 ? gapPx : 0);
      }
      canvasW = curX;
      canvasH = targetH;
    }

    if (canvasW > 16384 || canvasH > 16384) {
      throw new Error('拼接后总尺寸超出浏览器单图安全上限，请减少图片数量或降低分辨率');
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器画布不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
    for (const p of placements) {
      ctx.drawImage(p.img, p.x, p.y, p.w, p.h);
    }
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('导出长图失败'))), 'image/png');
    });
  } finally {
    urls.forEach((u) => URL.revokeObjectURL(u));
  }
}

export function PdfStudioModal({ open, onClose, connected = false, onSendFile }: PdfStudioModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [tab, setTab] = useState<PdfTab>('merge');
  const [mergeFiles, setMergeFiles] = useState<File[]>([]);
  const [splitFile, setSplitFile] = useState<File | null>(null);
  const [splitPages, setSplitPages] = useState<number>(0);
  const [pageRange, setPageRange] = useState('1-2');
  const [imgFiles, setImgFiles] = useState<File[]>([]);
  const [stitchFiles, setStitchFiles] = useState<File[]>([]);
  const [stitchDir, setStitchDir] = useState<'vertical' | 'horizontal'>('vertical');
  const [stitchGap, setStitchGap] = useState(8);

  const [busy, setBusy] = useState(false);
  const [resultFile, setResultFile] = useState<File | null>(null);
  const [resultNote, setResultNote] = useState('');
  const [error, setError] = useState('');

  // Native <dialog showModal()> lifecycle + light-dismiss pointer fallback
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const onNativeClose = () => onCloseRef.current();
    el.addEventListener('close', onNativeClose);

    if ('closedBy' in HTMLDialogElement.prototype) {
      return () => el.removeEventListener('close', onNativeClose);
    }
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && el.open) el.close();
      pressedOutside = false;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('close', onNativeClose);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
  }, []);

  const moveItem = <T,>(list: T[], index: number, delta: -1 | 1): T[] => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return list;
    const copy = list.slice();
    const [item] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, item);
    return copy;
  };

  const handleSelectSplitPdf = async (f: File | null) => {
    setSplitFile(f);
    setSplitPages(0);
    setError('');
    setResultFile(null);
    setResultNote('');
    if (!f) return;
    try {
      const count = await inspectPdfPageCount(new Uint8Array(await f.arrayBuffer()));
      setSplitPages(count);
      setPageRange(count > 1 ? `1-${Math.min(3, count)}` : '1');
    } catch {
      setError('无法读取该 PDF 文件，请确认文件未损坏且未被加密保护');
    }
  };

  const handleExecute = async () => {
    setError('');
    setResultFile(null);
    setResultNote('');
    setBusy(true);
    try {
      const ts = new Date().toISOString().slice(0, 10);
      if (tab === 'merge') {
        const bufs = await Promise.all(mergeFiles.map(async (f) => new Uint8Array(await f.arrayBuffer())));
        const outBytes = await mergePdfBytes(bufs);
        const blob = new Blob([outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength) as ArrayBuffer], { type: 'application/pdf' });
        const outFile = new File([blob], `流匣合并文档_${ts}.pdf`, { type: 'application/pdf' });
        setResultFile(outFile);
        setResultNote(`已将 ${mergeFiles.length} 份 PDF 合并完成，体积 ${formatBytes(outFile.size)}`);
        triggerLocalDownload(blob, outFile.name);
      } else if (tab === 'split') {
        if (!splitFile) throw new Error('请先选择一份 PDF 文档');
        const res = await extractPdfPages(new Uint8Array(await splitFile.arrayBuffer()), pageRange);
        const blob = new Blob([res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer], { type: 'application/pdf' });
        const base = splitFile.name.replace(/\.pdf$/i, '');
        const outFile = new File([blob], `${base}_提取${res.extractedCount}页.pdf`, { type: 'application/pdf' });
        setResultFile(outFile);
        setResultNote(`已从 ${res.pageCount} 页中精准提取 ${res.extractedCount} 页，体积 ${formatBytes(outFile.size)}`);
        triggerLocalDownload(blob, outFile.name);
      } else if (tab === 'img2pdf') {
        const prepared = await Promise.all(imgFiles.map(normalizeImageForPdf));
        const outBytes = await imagesToPdfBytes(prepared);
        const blob = new Blob([outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength) as ArrayBuffer], { type: 'application/pdf' });
        const outFile = new File([blob], `流匣图片转PDF_${ts}.pdf`, { type: 'application/pdf' });
        setResultFile(outFile);
        setResultNote(`已将 ${imgFiles.length} 张图片排版合成为 PDF，体积 ${formatBytes(outFile.size)}`);
        triggerLocalDownload(blob, outFile.name);
      } else {
        const pngBlob = await stitchImagesToPng(stitchFiles, stitchDir, stitchGap);
        const outFile = new File([pngBlob], `流匣拼长图_${ts}.png`, { type: 'image/png' });
        setResultFile(outFile);
        setResultNote(`已将 ${stitchFiles.length} 张图片无损拼接为长图，体积 ${formatBytes(outFile.size)}`);
        triggerLocalDownload(pngBlob, outFile.name);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '本地处理失败，请检查文件格式');
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      className="native-modal-dialog"
      style={{ inlineSize: 'min(780px, calc(100vw - 24px))', maxBlockSize: '90dvh' }}
    >
      <div className="native-modal-shell">
        <header className="native-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="admin-hero-icon" style={{ inlineSize: 36, blockSize: 36 }}>
              <IconFileText size={18} />
            </span>
            <div>
              <h1 id={titleId} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
                纯本地 PDF 与拼长图工坊
              </h1>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                全程在当前浏览器内存完成处理，不上传服务器任何字节
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="关闭窗口"
            onClick={onClose}
          >
            <IconClose size={16} />
          </button>
        </header>

        <div className="native-modal-body" style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {(
              [
                ['merge', 'PDF 合并'],
                ['split', 'PDF 拆分 / 提取页'],
                ['img2pdf', '多图转 PDF'],
                ['stitch', '多图无缝拼长图']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn btn-sm ${tab === k ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  setTab(k);
                  setError('');
                  setResultFile(null);
                  setResultNote('');
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {error && <div className="notice-banner notice-banner-danger">{error}</div>}
          {resultNote && (
            <div className="notice-banner notice-banner-success" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <IconCheck size={15} />
                <span>{resultNote}（已自动触发本地保存）</span>
              </span>
              {resultFile && connected && onSendFile && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    onSendFile(resultFile);
                    onClose();
                  }}
                >
                  <IconTransfer size={14} />
                  <span>直接发送给已连设备</span>
                </button>
              )}
            </div>
          )}

          {tab === 'merge' && (
            <div style={{ display: 'grid', gap: 12 }}>
              <FileDropInput
                label="点击或拖入多份 PDF 文档"
                accept="application/pdf,.pdf"
                multiple
                hint="支持按任意顺序上下调整后无损合并为单份 PDF"
                onFilesSelect={(list) => {
                  const next = list.filter((f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
                  setMergeFiles((prev) => [...prev, ...next]);
                }}
              />
              {mergeFiles.length > 0 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  {mergeFiles.map((f, idx) => (
                    <div
                      key={`${f.name}_${idx}`}
                      className="panel"
                      style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
                    >
                      <span style={{ fontSize: 13, minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <strong>{idx + 1}.</strong> {f.name} · {formatBytes(f.size)}
                      </span>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === 0} onClick={() => setMergeFiles((p) => moveItem(p, idx, -1))}>
                          上移
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === mergeFiles.length - 1} onClick={() => setMergeFiles((p) => moveItem(p, idx, 1))}>
                          下移
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMergeFiles((p) => p.filter((_, i) => i !== idx))}>
                          移除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'split' && (
            <div style={{ display: 'grid', gap: 12 }}>
              <FileDropInput
                label={splitFile ? `已选文档（共 ${splitPages} 页）` : '选择需要拆分的 PDF 文档'}
                accept="application/pdf,.pdf"
                file={splitFile}
                hint="支持提取单页、连续区间或不连续组合页"
                onChange={(f) => void handleSelectSplitPdf(f)}
              />
              <div className="field-group">
                <label htmlFor="pdf-page-range">提取页码范围（当前文档共 {splitPages || '—'} 页）</label>
                <input
                  id="pdf-page-range"
                  className="input"
                  placeholder="例如：1-3, 5, 8-10"
                  value={pageRange}
                  onChange={(e) => setPageRange(e.target.value)}
                />
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  支持英文或中文逗号分隔，例如输入「1-3, 6」会按顺序导出第 1、2、3、6 页。
                </span>
              </div>
            </div>
          )}

          {tab === 'img2pdf' && (
            <div style={{ display: 'grid', gap: 12 }}>
              <FileDropInput
                label="点击或拖入多张图片（JPG / PNG / WebP）"
                accept="image/*"
                multiple
                hint="自动按图片横竖比例适配 A4 页面并留白居中"
                onFilesSelect={(list) => {
                  setImgFiles((prev) => [...prev, ...list]);
                }}
              />
              {imgFiles.length > 0 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  {imgFiles.map((f, idx) => (
                    <div
                      key={`${f.name}_${idx}`}
                      className="panel"
                      style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
                    >
                      <span style={{ fontSize: 13, minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <strong>第 {idx + 1} 页</strong> · {f.name}（{formatBytes(f.size)}）
                      </span>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === 0} onClick={() => setImgFiles((p) => moveItem(p, idx, -1))}>
                          上移
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === imgFiles.length - 1} onClick={() => setImgFiles((p) => moveItem(p, idx, 1))}>
                          下移
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImgFiles((p) => p.filter((_, i) => i !== idx))}>
                          移除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'stitch' && (
            <div style={{ display: 'grid', gap: 12 }}>
              <FileDropInput
                label="点击或拖入多张截图 / 照片"
                accept="image/*"
                multiple
                hint="适合聊天记录、长文档截图、多张凭证无缝拼接导出高清 PNG"
                onFilesSelect={(list) => {
                  setStitchFiles((prev) => [...prev, ...list]);
                }}
              />
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${stitchDir === 'vertical' ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setStitchDir('vertical')}
                  >
                    竖向长图
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${stitchDir === 'horizontal' ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setStitchDir('horizontal')}
                  >
                    横向拼图
                  </button>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <span>图间留白：{stitchGap}px</span>
                  <input
                    type="range"
                    min={0}
                    max={36}
                    step={2}
                    value={stitchGap}
                    onChange={(e) => setStitchGap(Number(e.target.value))}
                  />
                </label>
              </div>
              {stitchFiles.length > 0 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  {stitchFiles.map((f, idx) => (
                    <div
                      key={`${f.name}_${idx}`}
                      className="panel"
                      style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
                    >
                      <span style={{ fontSize: 13, minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <strong>图 {idx + 1}</strong> · {f.name}（{formatBytes(f.size)}）
                      </span>
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === 0} onClick={() => setStitchFiles((p) => moveItem(p, idx, -1))}>
                          上移
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={idx === stitchFiles.length - 1} onClick={() => setStitchFiles((p) => moveItem(p, idx, 1))}>
                          下移
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStitchFiles((p) => p.filter((_, i) => i !== idx))}>
                          移除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="native-modal-foot">
          <span style={{ fontSize: 12, color: 'var(--ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconShield size={14} />
            <span>纯浏览器本地处理 · 零服务器上传</span>
          </span>
          <div style={{ display: 'inline-flex', gap: 8 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={
                busy ||
                (tab === 'merge' && mergeFiles.length < 2) ||
                (tab === 'split' && !splitFile) ||
                (tab === 'img2pdf' && imgFiles.length < 1) ||
                (tab === 'stitch' && stitchFiles.length < 2)
              }
              onClick={() => void handleExecute()}
            >
              {tab === 'stitch' ? <IconLayers size={14} /> : <IconDownload size={14} />}
              <span>
                {busy
                  ? '本地生成中...'
                  : tab === 'merge'
                    ? '开始合并并保存'
                    : tab === 'split'
                      ? '提取页面并保存'
                      : tab === 'img2pdf'
                        ? '合成 PDF 并保存'
                        : '生成高清长图'}
              </span>
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
