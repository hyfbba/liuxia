import { useEffect, useRef, useState } from 'react';
import {
  IconCheck,
  IconLock,
  IconMedia,
  IconPause,
  IconPlay,
  IconScan,
  IconShield,
  IconTransfer
} from './Icons';

type StageMode = 'transfer' | 'scan' | 'media' | 'vault';

const STAGE_TABS: Array<{ id: StageMode; label: string }> = [
  { id: 'transfer', label: '局域网直传' },
  { id: 'scan', label: '文档扫描' },
  { id: 'media', label: '视频压缩' },
  { id: 'vault', label: '离线加密' }
];

export function HeroKineticStage() {
  const [mode, setMode] = useState<StageMode>('transfer');
  const [paused, setPaused] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef({ x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 });

  useEffect(() => {
    const canvas = canvasRef.current;
    const shell = shellRef.current;
    if (!canvas || !shell) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let isInView = true;
    let phase = 0;

    const resize = () => {
      const rect = shell.getBoundingClientRect();
      width = Math.max(320, Math.round(rect.width));
      height = Math.max(260, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    // Draw fine silk-screen sage-green halftone flow field (organic twin-wave silhouette)
    const drawFrame = (t: number) => {
      ctx.clearRect(0, 0, width, height);

      // Smooth pointer spring interpolation
      const p = pointerRef.current;
      p.x += (p.tx - p.x) * 0.06;
      p.y += (p.ty - p.y) * 0.06;

      const spacing = width < 640 ? 10 : 8.5;
      const cols = Math.ceil(width / spacing) + 1;
      const rows = Math.ceil(height / spacing) + 1;

      const cx = width * 0.5;
      const cy = height * 0.52;
      const px = width * p.x;
      const py = height * p.y;

      ctx.fillStyle = 'rgba(104, 134, 93, 0.56)';
      ctx.beginPath();

      for (let r = 0; r < rows; r++) {
        const y = r * spacing;
        const ny = (y - cy) / (height * 0.54);

        for (let c = 0; c < cols; c++) {
          const x = c * spacing + (r % 2 === 0 ? 0 : spacing * 0.5);
          const nx = (x - cx) / (width * 0.46);

          // Graceful symmetrical organic wing/stream contour with luminous center negative space
          const ax = Math.abs(nx);
          const wingCurve = Math.sin(ax * 2.5 - t * 0.65) * 0.32 + Math.cos(ny * 2.2 + t * 0.45) * 0.24;
          const radial = Math.sqrt(nx * nx * 0.78 + ny * ny * 1.12);
          const centerClearing = Math.exp(-Math.pow(radial * 1.45, 2)) * 0.58;
          const perimeterDensity = Math.min(1, Math.max(0, (radial - 0.16) * 0.92));

          // Subtle pointer magnetic wave
          const dx = x - px;
          const dy = y - py;
          const distSq = dx * dx + dy * dy;
          const ripple = distSq < 26000 ? Math.exp(-distSq / 12000) * 0.35 : 0;

          const density = Math.max(
            0.05,
            Math.min(1, 0.46 + perimeterDensity * 0.44 + wingCurve * 0.28 - centerClearing + ripple)
          );
          const radius = spacing * (0.09 + density * 0.27);

          ctx.moveTo(x + radius, y);
          ctx.arc(x, y, radius, 0, Math.PI * 2);
        }
      }

      ctx.fill();
    };

    resize();
    drawFrame(0);

    const onResize = () => {
      resize();
      drawFrame(phase);
    };
    window.addEventListener('resize', onResize, { passive: true });

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          isInView = entries[0]?.isIntersecting ?? true;
        },
        { threshold: 0.05 }
      );
      io.observe(shell);
    }

    if (!prefersReduced && !paused) {
      let lastTs = performance.now();
      const tick = (now: number) => {
        const dt = Math.min(0.05, (now - lastTs) / 1000);
        lastTs = now;
        if (isInView) {
          phase += dt;
          drawFrame(phase);
        }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      if (io) io.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [paused]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerRef.current.tx = (e.clientX - rect.left) / rect.width;
    pointerRef.current.ty = (e.clientY - rect.top) / rect.height;
  };

  const handlePointerLeave = () => {
    pointerRef.current.tx = 0.5;
    pointerRef.current.ty = 0.5;
  };

  return (
    <div
      ref={shellRef}
      className="hero-stage-shell hero-enter hero-enter-delay-4"
      data-paused={paused ? 'true' : 'false'}
      aria-label="流匣跨端协同与本地文件处理动态展示"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <canvas ref={canvasRef} className="hero-halftone-canvas" aria-hidden="true" />

      <div className="hero-stage-scrim">
        <div className="hero-stage-topbar">
          <div className="stage-mode-tabs" role="tablist" aria-label="核心场景演示切换">
            {STAGE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className="stage-mode-tab"
                aria-selected={mode === tab.id}
                onClick={() => setMode(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="motion-toggle-btn"
            onClick={() => setPaused((v) => !v)}
          >
            {paused ? <IconPlay size={12} /> : <IconPause size={12} />}
            <span>{paused ? '播放动效' : '暂停动效'}</span>
          </button>
        </div>

        {mode === 'transfer' && (
          <div key="transfer" className="stage-scene">
            <div className="desktop-mockup">
              <div className="mockup-bar">
                <div className="mockup-dots">
                  <span />
                  <span />
                  <span />
                </div>
                <span>流匣网页工作台 · 局域网端到端直连</span>
                <span className="badge badge-success">零落盘</span>
              </div>
              <div className="mockup-body">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 600 }}>已连接：我的安卓手机</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      保存目录：桌面 / 流匣接收（已确认）
                    </div>
                  </div>
                  <span className="badge badge-accent">48.6 MB/秒</span>
                </div>

                <div className="transfer-row">
                  <div>
                    <div style={{ fontWeight: 500 }}>入职材料高清扫描件.pdf</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      4.2 MB · SHA-256 逐块校验通过
                    </div>
                  </div>
                  <span className="badge badge-success">已保存</span>
                </div>

                <div className="transfer-row">
                  <div>
                    <div style={{ fontWeight: 500 }}>产品演示视频_压缩版.mp4</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      18.4 MB · 硬件编码压至 20 MB 以内
                    </div>
                  </div>
                  <span className="badge badge-ember">传输中 86%</span>
                </div>
              </div>
            </div>

            <div className="stage-bridge">
              <div className="bridge-stream-track" aria-hidden="true">
                <span className="bridge-stream-pulse" />
              </div>
              <div className="bridge-pill">
                <IconTransfer size={14} />
                <span>内网满速直连</span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--ink-secondary)', fontWeight: 500 }}>
                0 字节留存服务器
              </span>
            </div>

            <div className="phone-mockup">
              <div className="phone-notch" />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                <strong>流匣</strong>
                <span className="badge badge-success" style={{ paddingBlock: 2 }}>已配对</span>
              </div>

              <div
                style={{
                  background: 'var(--surface-page)',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 14,
                  padding: 12,
                  display: 'grid',
                  gap: 8
                }}
              >
                <div style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>支持手机全品类互传</div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>相册原图 · 文档 · 已安装 APK</div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <span className="badge">确认保存</span>
                  <span className="badge">自选目录</span>
                  <span className="badge">自动清缓存</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--ink-tertiary)', paddingInline: 4 }}>
                <IconShield size={13} />
                <span>安卓 13+ 实时折射液态玻璃底栏</span>
              </div>

              <div className="phone-glass-nav" aria-hidden="true">
                <span className="active-pill">互传</span>
                <span>处理</span>
                <span>工具</span>
                <span>我的</span>
              </div>
            </div>
          </div>
        )}

        {mode === 'scan' && (
          <div key="scan" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="badge badge-accent">
                  <IconScan size={13} />
                  <span>计算视觉扫描引擎</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>全离线本地运行</span>
              </div>
              <div className="scan-doc-preview" aria-hidden="true">
                <svg width="160" height="122" viewBox="0 0 160 122" fill="none">
                  <rect x="26" y="10" width="108" height="102" rx="8" fill="#ffffff" stroke="#111111" strokeWidth="1.2" />
                  <path d="M44 34h52M44 50h72M44 66h64M44 82h40" stroke="#8a847d" strokeWidth="1.5" strokeLinecap="round" />
                  <path d="M18 24V10h14M142 24V10h-14M18 98v14h14M142 98v14h-14" stroke="#3d5e3e" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <div className="scan-laser-line" />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge">四边形边缘检测</span>
                <span className="badge">八自由度透视拉正</span>
                <span className="badge">积分图去阴影</span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 21, marginBlockEnd: 8 }}>拍完即得双层可搜索 PDF</h3>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.7 }}>
                  自动裁边校正畸变并去除桌面阴影，支持手写签章、合并拆分与按需拉取的离线文字识别语言包，识别出的透明文字层可直接复制检索。
                </p>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="transfer-row">
                  <span>高清黑白增强 + 防盗水印</span>
                  <span className="badge badge-success">
                    <IconCheck size={12} />
                    <span>离线完成</span>
                  </span>
                </div>
                <div className="transfer-row">
                  <span>图片层无损保留 · 透明中文可检索</span>
                  <span className="badge badge-accent">双层 PDF</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {mode === 'media' && (
          <div key="media" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="badge badge-ember">
                  <IconMedia size={13} />
                  <span>硬件加速音视频工坊</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>按目标体积精准压缩</span>
              </div>
              <div style={{ display: 'grid', gap: 12, paddingBlock: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>原始 4K 录屏素材</span>
                  <strong className="mono" style={{ fontSize: 20 }}>142.0 MB</strong>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: '100%', background: '#d8d2ca' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: 'var(--accent)', fontWeight: 500 }}>设定目标 20 MB 内自动反推码率</span>
                  <strong className="mono" style={{ fontSize: 22, color: 'var(--accent)' }}>18.6 MB</strong>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: '14%' }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge">系统硬编解码</span>
                <span className="badge">帧级时间轴裁剪</span>
                <span className="badge">视频转动态 GIF</span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 21, marginBlockEnd: 8 }}>不塞臃肿巨库，直调硬件管线</h3>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.7 }}>
                  直接调用安卓系统硬件编解码器，轻量化包体即可高速完成目标体积压缩、一键提取纯音频、消除原声与 LZW 动态 GIF 生成。
                </p>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="transfer-row">
                  <span>体积压缩比</span>
                  <strong className="mono" style={{ color: 'var(--accent)' }}>-86.9%</strong>
                </div>
                <div className="transfer-row">
                  <span>任务完成后自动回收中间缓存</span>
                  <span className="badge badge-success">零膨胀</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {mode === 'vault' && (
          <div key="vault" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="badge badge-success">
                  <IconLock size={13} />
                  <span>端到端加密箱（.lxvault）</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>手机电脑双向互通</span>
              </div>
              <div style={{ display: 'grid', gap: 10, paddingBlock: 6 }}>
                <div className="transfer-row">
                  <span>加密算法</span>
                  <strong className="mono">AES-256-GCM</strong>
                </div>
                <div className="transfer-row">
                  <span>口令密钥派生</span>
                  <strong className="mono">PBKDF2-SHA256</strong>
                </div>
                <div className="transfer-row">
                  <span>网页端解密位置</span>
                  <span className="badge badge-success">纯浏览器本地离线</span>
                </div>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 21, marginBlockEnd: 8 }}>敏感证件与合同，加密后再发出</h3>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.7 }}>
                  手机端流式封装 `.lxvault` 加密包，收件方无需安装任何软件，在电脑浏览器打开流匣网页互传工作台即可离线输入口令直接解密校验。
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge">照片敏感区涂抹打码</span>
                <span className="badge">一键清除 EXIF 定位</span>
                <span className="badge">证件防盗平铺水印</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
