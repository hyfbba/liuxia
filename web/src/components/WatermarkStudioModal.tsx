import { useEffect, useRef, useState } from 'react';
import { FileDropInput } from './FileDropInput';
import { IconCheck, IconDownload, IconShield, IconTransfer } from './Icons';

export type WatermarkLayout = 'tiled' | 'stamp' | 'corner';

export interface WatermarkTemplate {
  id: string;
  name: string;
  text: string;
  layout: WatermarkLayout;
  color: string;
  opacity: number;
  fontSize: number;
  angle: number;
  spacing: number;
}

function todayLabel(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export const WATERMARK_TEMPLATES: WatermarkTemplate[] = [
  {
    id: 'id_card',
    name: '证件专用·斜向密铺',
    text: '仅供办理相关业务使用 · 复印他用无效',
    layout: 'tiled',
    color: '#3c3c42',
    opacity: 0.34,
    fontSize: 28,
    angle: -28,
    spacing: 150
  },
  {
    id: 'resume',
    name: '简历入职·轻雅平铺',
    text: `仅供求职入职审核使用 · ${todayLabel()}`,
    layout: 'tiled',
    color: '#5a5752',
    opacity: 0.22,
    fontSize: 24,
    angle: -24,
    spacing: 190
  },
  {
    id: 'contract_stamp',
    name: '合同审阅·居中印章',
    text: `内部审核专用 · ${todayLabel()}`,
    layout: 'stamp',
    color: '#b83227',
    opacity: 0.42,
    fontSize: 34,
    angle: -16,
    spacing: 160
  },
  {
    id: 'photo_corner',
    name: '原创图片·右下角标',
    text: `流匣离线保护 · ${todayLabel()}`,
    layout: 'corner',
    color: '#ffffff',
    opacity: 0.72,
    fontSize: 24,
    angle: 0,
    spacing: 120
  },
  {
    id: 'sage_security',
    name: '双行防伪·黛青安全纹',
    text: `仅限本次核验使用 | ${todayLabel()}`,
    layout: 'tiled',
    color: '#2f5233',
    opacity: 0.3,
    fontSize: 26,
    angle: -32,
    spacing: 165
  },
  {
    id: 'custom',
    name: '自由自定义',
    text: '自定义保护水印文案',
    layout: 'tiled',
    color: '#222222',
    opacity: 0.32,
    fontSize: 28,
    angle: -28,
    spacing: 160
  }
];

const COLOR_PRESETS = [
  { label: '石墨灰', value: '#3c3c42' },
  { label: '纯白色', value: '#ffffff' },
  { label: '朱砂红', value: '#b83227' },
  { label: '黛青色', value: '#2f5233' },
  { label: '炭黑色', value: '#111111' }
];

interface WatermarkStudioModalProps {
  open: boolean;
  connected: boolean;
  onClose: () => void;
  onSendFile?: (file: File) => void;
}

export function WatermarkStudioModal({
  open,
  connected,
  onClose,
  onSendFile
}: WatermarkStudioModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [activeTpl, setActiveTpl] = useState<string>(WATERMARK_TEMPLATES[0].id);

  const [text, setText] = useState(WATERMARK_TEMPLATES[0].text);
  const [layout, setLayout] = useState<WatermarkLayout>(WATERMARK_TEMPLATES[0].layout);
  const [color, setColor] = useState(WATERMARK_TEMPLATES[0].color);
  const [opacity, setOpacity] = useState(WATERMARK_TEMPLATES[0].opacity);
  const [fontSize, setFontSize] = useState(WATERMARK_TEMPLATES[0].fontSize);
  const [angle, setAngle] = useState(WATERMARK_TEMPLATES[0].angle);
  const [spacing, setSpacing] = useState(WATERMARK_TEMPLATES[0].spacing);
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
      setError('');
      return;
    }
    const url = URL.createObjectURL(sourceFile);
    let active = true;
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!active) return;
      setImageEl(img);
      setError('');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (!active) return;
      setImageEl(null);
      setError('当前图片无法解码（如苹果 HEIC 格式请先转为 JPG/PNG，或在流匣安卓端处理）');
    };
    img.src = url;
    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [sourceFile]);

  const applyTemplate = (tpl: WatermarkTemplate) => {
    setActiveTpl(tpl.id);
    setText(tpl.text);
    setLayout(tpl.layout);
    setColor(tpl.color);
    setOpacity(tpl.opacity);
    setFontSize(tpl.fontSize);
    setAngle(tpl.angle);
    setSpacing(tpl.spacing);
  };

  const renderToCanvas = (canvas: HTMLCanvasElement, img: HTMLImageElement, maxSide?: number) => {
    let w = img.naturalWidth;
    let h = img.naturalHeight;
    if (maxSide && Math.max(w, h) > maxSide) {
      const ratio = maxSide / Math.max(w, h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Fill white background before drawing so transparent PNGs never turn solid black on JPEG export
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const content = text.trim();
    if (!content) return;

    const scale = Math.max(0.55, Math.min(3.2, w / 960));
    const pxSize = Math.round(fontSize * scale);
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.font = `600 ${pxSize}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;

    if (layout === 'tiled') {
      const textWidth = Math.max(120, ctx.measureText(content).width);
      const stepX = textWidth + Math.round(spacing * scale);
      const stepY = Math.max(Math.round(pxSize * 3.1), Math.round(spacing * 0.72 * scale));
      ctx.translate(w / 2, h / 2);
      ctx.rotate((angle * Math.PI) / 180);
      const diag = Math.hypot(w, h);
      for (let y = -diag; y < diag; y += stepY) {
        for (let x = -diag; x < diag; x += stepX) {
          ctx.fillText(content, x, y);
        }
      }
    } else if (layout === 'stamp') {
      ctx.translate(w / 2, h / 2);
      ctx.rotate((angle * Math.PI) / 180);
      const tw = ctx.measureText(content).width;
      const padX = Math.round(pxSize * 0.9);
      const padY = Math.round(pxSize * 0.65);
      const bw = tw + padX * 2;
      const bh = pxSize + padY * 2;
      ctx.lineWidth = Math.max(2, Math.round(3 * scale));
      ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
      ctx.lineWidth = Math.max(1, Math.round(1.2 * scale));
      ctx.strokeRect(-bw / 2 + 5 * scale, -bh / 2 + 5 * scale, bw - 10 * scale, bh - 10 * scale);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(content, 0, 0);
    } else {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.shadowColor = 'rgba(0,0,0,0.38)';
      ctx.shadowBlur = 6;
      ctx.fillText(content, w - Math.round(28 * scale), h - Math.round(24 * scale));
    }
    ctx.restore();
  };

  useEffect(() => {
    if (canvasRef.current && imageEl) {
      renderToCanvas(canvasRef.current, imageEl, 960);
    }
  }, [imageEl, text, layout, color, opacity, fontSize, angle, spacing]);

  const exportFullImageBlob = async (): Promise<File | null> => {
    if (!imageEl || !sourceFile) return null;
    const outCanvas = document.createElement('canvas');
    renderToCanvas(outCanvas, imageEl, 3200);
    return new Promise((resolve) => {
      outCanvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          const base = sourceFile.name.replace(/\.[^.]+$/, '');
          resolve(new File([blob], `${base}_水印保护.jpg`, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.92
      );
    });
  };

  const handleSaveLocally = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const outFile = await exportFullImageBlob();
      if (!outFile) {
        setError('导出图片失败（图片分辨率过高或浏览器画布受限），请换一张图片重试');
        return;
      }
      const url = URL.createObjectURL(outFile);
      const a = document.createElement('a');
      a.href = url;
      a.download = outFile.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice(`已直接保存到本地（已自动剥离拍摄定位与 EXIF）：${outFile.name}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSendToPeer = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const outFile = await exportFullImageBlob();
      if (!outFile || !onSendFile) {
        setError('导出图片失败，请重试');
        return;
      }
      onSendFile(outFile);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      style={{ maxInlineSize: 'min(760px, calc(100dvw - 28px))' }}
      aria-labelledby="watermark-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <IconShield />
          <h1 id="watermark-studio-title" style={{ fontSize: 19 }}>
            本地证件加水印与防盗保护（无需传输，可直接存本地）
          </h1>
        </div>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
          全部在当前浏览器本地渲染并自动剥离拍摄定位元数据，选模板或自由微调后可直接保存到本机。
        </p>
      </div>

      <div className="modal-body" style={{ maxBlockSize: '68dvh' }}>
        <FileDropInput
          label="选择本地图片（支持 JPG / PNG / WebP）"
          hint="图片全程留在本机内存，绝不上传至任何服务器"
          accept="image/*"
          file={sourceFile}
          onChange={(f) => {
            setSourceFile(f);
            setNotice('');
          }}
        />

        <div className="field">
          <label>选择水印模板</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {WATERMARK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={`btn btn-sm ${activeTpl === tpl.id ? 'btn-dark' : 'btn-secondary'}`}
                onClick={() => applyTemplate(tpl)}
              >
                {activeTpl === tpl.id && <IconCheck size={13} />}
                <span>{tpl.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div className="field">
            <label htmlFor="wm-text">自定义水印文字</label>
            <input
              id="wm-text"
              type="text"
              className="input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="输入用途说明或防盗文字"
            />
          </div>

          <div className="field">
            <label>水印排布样式</label>
            <div style={{ display: 'flex', gap: 6 }}>
              {(
                [
                  ['tiled', '全图平铺'],
                  ['stamp', '居中印章'],
                  ['corner', '右下角标']
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`btn btn-sm ${layout === id ? 'btn-dark' : 'btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => setLayout(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          <div className="field">
            <label htmlFor="wm-opacity">透明度（{Math.round(opacity * 100)}%）</label>
            <input
              id="wm-opacity"
              type="range"
              min={0.08}
              max={0.9}
              step={0.02}
              value={opacity}
              onChange={(e) => setOpacity(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label htmlFor="wm-size">字号（{fontSize}）</label>
            <input
              id="wm-size"
              type="range"
              min={16}
              max={56}
              step={1}
              value={fontSize}
              onChange={(e) => setFontSize(Number(e.target.value))}
            />
          </div>
          {layout !== 'corner' && (
            <div className="field">
              <label htmlFor="wm-angle">旋转角度（{angle}°）</label>
              <input
                id="wm-angle"
                type="range"
                min={-60}
                max={60}
                step={2}
                value={angle}
                onChange={(e) => setAngle(Number(e.target.value))}
              />
            </div>
          )}
          {layout === 'tiled' && (
            <div className="field">
              <label htmlFor="wm-space">疏密间距（{spacing}）</label>
              <input
                id="wm-space"
                type="range"
                min={80}
                max={320}
                step={10}
                value={spacing}
                onChange={(e) => setSpacing(Number(e.target.value))}
              />
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>水印颜色：</span>
          {COLOR_PRESETS.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`btn btn-sm ${color === c.value ? 'btn-dark' : 'btn-secondary'}`}
              onClick={() => setColor(c.value)}
            >
              <span
                style={{
                  inlineSize: 11,
                  blockSize: 11,
                  borderRadius: '50%',
                  background: c.value,
                  border: '1px solid rgba(0,0,0,0.22)'
                }}
              />
              <span>{c.label}</span>
            </button>
          ))}
        </div>

        {imageEl && (
          <div
            style={{
              borderRadius: 16,
              border: '1px solid var(--border-hairline)',
              background: 'var(--surface-page)',
              padding: 12,
              display: 'grid',
              placeItems: 'center'
            }}
          >
            <canvas
              ref={canvasRef}
              style={{ maxInlineSize: '100%', maxBlockSize: 280, borderRadius: 10 }}
              aria-label="水印实时效果预览"
            />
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
            onClick={() => void handleSendToPeer()}
          >
            <IconTransfer size={15} />
            <span>{busy ? '导出中...' : '直接发给对方'}</span>
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={!imageEl || busy}
          onClick={() => void handleSaveLocally()}
        >
          <IconDownload size={15} />
          <span>{busy ? '正在生成水印...' : '不传输，直接保存到本地'}</span>
        </button>
      </div>
    </dialog>
  );
}
