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

const MEDIA_PRESETS = [
  { id: '10m', label: '目标 10 兆内', outMB: 9.4, ratio: 93.4, widthPct: 8 },
  { id: '20m', label: '目标 20 兆内', outMB: 18.6, ratio: 86.9, widthPct: 14 },
  { id: '50m', label: '目标 50 兆内', outMB: 46.8, ratio: 67.0, widthPct: 33 }
] as const;

export function HeroKineticStage() {
  const [mode, setMode] = useState<StageMode>('transfer');
  const [paused, setPaused] = useState(false);
  const [scanSplit, setScanSplit] = useState(56);
  const [mediaPresetIdx, setMediaPresetIdx] = useState(1);
  const [simProgress, setSimProgress] = useState(84);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef({ x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 });
  const phaseRef = useRef(0);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (paused || prefersReduced || mode !== 'transfer') return;
    const timer = window.setInterval(() => {
      setSimProgress((prev) => (prev >= 99 ? 42 : prev + 3));
    }, 900);
    return () => window.clearInterval(timer);
  }, [paused, mode]);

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

    const resize = () => {
      const rect = shell.getBoundingClientRect();
      width = Math.max(320, Math.round(rect.width));
      height = Math.max(260, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = (t: number) => {
      ctx.clearRect(0, 0, width, height);

      const p = pointerRef.current;
      p.x += (p.tx - p.x) * 0.07;
      p.y += (p.ty - p.y) * 0.07;

      const spacing = width < 640 ? 15 : 13;
      const cols = Math.ceil(width / spacing) + 1;
      const rows = Math.ceil(height / spacing) + 1;

      const cx = width * 0.5;
      const cy = height * 0.5;
      const px = width * p.x;
      const py = height * p.y;

      // Subtle celadon radial light near pointer on anodized obsidian
      const glow = ctx.createRadialGradient(px, py, 10, px, py, 240);
      glow.addColorStop(0, 'rgba(94, 234, 212, 0.085)');
      glow.addColorStop(1, 'rgba(94, 234, 212, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.beginPath();

      for (let r = 0; r < rows; r++) {
        const y = r * spacing;
        const ny = (y - cy) / (height * 0.56);

        for (let c = 0; c < cols; c++) {
          const x = c * spacing;
          const nx = (x - cx) / (width * 0.48);

          const wave = Math.sin(nx * 2.2 - t * 0.52) * 0.22 + Math.cos(ny * 2.1 + t * 0.38) * 0.18;
          const radial = Math.sqrt(nx * nx * 0.72 + ny * ny * 1.05);
          const edgeDensity = Math.min(1, Math.max(0, (radial - 0.18) * 0.85));

          const dx = x - px;
          const dy = y - py;
          const distSq = dx * dx + dy * dy;
          const spotlight = distSq < 36000 ? Math.exp(-distSq / 15000) * 0.58 : 0;

          const density = Math.max(0.08, Math.min(1, 0.22 + edgeDensity * 0.38 + wave * 0.2 + spotlight));
          const radius = spacing * (0.04 + density * 0.135);

          ctx.moveTo(x + radius, y);
          ctx.arc(x, y, radius, 0, Math.PI * 2);
        }
      }

      ctx.fill();
    };

    resize();
    drawFrame(phaseRef.current);

    const onResize = () => {
      resize();
      drawFrame(phaseRef.current);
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
          phaseRef.current += dt;
          drawFrame(phaseRef.current);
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

  const activeMedia = MEDIA_PRESETS[mediaPresetIdx];

  return (
    <div
      ref={shellRef}
      className="hero-stage-shell hero-enter hero-enter-delay-3"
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
            {paused ? <IconPlay size={11} /> : <IconPause size={11} />}
            <span>{paused ? '继续动效' : '暂停动效'}</span>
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
                <span className="stage-tag-dark stage-tag-live">
                  <span className="status-dot" />
                  <span>零落盘</span>
                </span>
              </div>
              <div className="mockup-body">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 14.5, fontWeight: 600 }}>已配对：我的安卓手机</div>
                    <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.54)' }}>
                      保存目录：桌面 / 流匣接收（接收前已确认）
                    </div>
                  </div>
                  <span className="stage-tag-dark tabular">86.4 兆/秒</span>
                </div>

                <div className="stage-row-dark">
                  <div>
                    <div style={{ fontWeight: 500 }}>入职材料高清扫描件.pdf</div>
                    <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.52)' }}>
                      4.2 兆 · 完整性逐块校验通过
                    </div>
                  </div>
                  <span className="stage-tag-dark stage-tag-live">已保存</span>
                </div>

                <div className="stage-row-dark" style={{ display: 'grid', gap: 7 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div>
                      <div style={{ fontWeight: 500 }}>产品演示视频_压缩版.mp4</div>
                      <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.52)' }}>
                        18.6 兆 · 硬件编码压至 20 兆以内
                      </div>
                    </div>
                    <span className="stage-tag-dark tabular">{simProgress}%</span>
                  </div>
                  <div style={{ blockSize: 4, borderRadius: 999, background: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${simProgress}%`,
                        blockSize: '100%',
                        background: 'linear-gradient(90deg, #5eead4, #ffffff)',
                        transition: 'width 500ms var(--ease-out)'
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="stage-bridge">
              <div className="bridge-stream-track" aria-hidden="true">
                <span className="bridge-stream-pulse" />
              </div>
              <div className="bridge-pill">
                <IconTransfer size={13} />
                <span>内网直连</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'rgba(250,250,250,0.56)' }}>
                0 字节服务器流量
              </span>
            </div>

            <div className="phone-mockup">
              <div className="phone-notch" />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <strong>流匣</strong>
                <span className="stage-tag-dark stage-tag-live" style={{ paddingBlock: 1 }}>已直连</span>
              </div>

              <div
                style={{
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.09)',
                  borderRadius: 12,
                  padding: 11,
                  display: 'grid',
                  gap: 7
                }}
              >
                <div style={{ fontSize: 11, color: 'rgba(250,250,250,0.52)' }}>手机全品类文件直发</div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>相册原图 · 文档 · 已装安装包</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>确认保存</span>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>自选目录</span>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>清缓存</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'rgba(250,250,250,0.56)', paddingInline: 2 }}>
                <IconShield size={12} />
                <span>端到端加密通道</span>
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="stage-tag-dark">
                  <IconScan size={13} />
                  <span>计算视觉扫描引擎</span>
                </span>
                <span style={{ fontSize: 12, color: 'rgba(250,250,250,0.6)' }}>拖动下方滑块对比增强前后</span>
              </div>

              <div className="scan-compare-box" aria-label="文档扫描去阴影与拉正效果前后对比">
                {/* Base layer: skewed shadowed raw photo */}
                <div className="scan-compare-layer" style={{ background: '#18181b' }}>
                  <svg width="210" height="146" viewBox="0 0 210 146" fill="none">
                    <polygon points="36,18 168,28 184,128 24,116" fill="#3f3f46" stroke="rgba(255,255,255,0.2)" />
                    <polygon points="94,22 168,28 184,128 114,122" fill="rgba(0,0,0,0.34)" />
                    <path d="M52 44l86 7M50 62l92 7M48 80l78 6M46 98l56 4" stroke="rgba(255,255,255,0.28)" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                  <span style={{ position: 'absolute', insetInlineStart: 12, insetBlockEnd: 10, fontSize: 11, color: 'rgba(255,255,255,0.58)' }}>
                    拍摄原图（畸变带阴影）
                  </span>
                </div>

                {/* Top clipped layer: crisp deskewed enhanced scan */}
                <div
                  className="scan-compare-layer"
                  style={{
                    background: '#0f171a',
                    clipPath: `inset(0 ${100 - scanSplit}% 0 0)`
                  }}
                >
                  <svg width="210" height="146" viewBox="0 0 210 146" fill="none">
                    <rect x="44" y="14" width="122" height="118" rx="4" fill="#fafafa" />
                    <path d="M62 38h66M62 56h86M62 74h78M62 92h54M62 108h38" stroke="#18181b" strokeWidth="2.4" strokeLinecap="round" />
                    <rect x="128" y="96" width="22" height="22" rx="3" stroke="#0f766e" strokeWidth="1.6" />
                  </svg>
                  <span style={{ position: 'absolute', insetInlineEnd: 12, insetBlockEnd: 10, fontSize: 11, color: '#5eead4' }}>
                    拉正去阴影增强稿
                  </span>
                </div>

                <div className="scan-compare-divider" style={{ insetInlineStart: `${scanSplit}%` }}>
                  <span className="scan-compare-knob">↔</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 11.5, color: 'rgba(250,250,250,0.6)', whiteSpace: 'nowrap' }}>拖动对比</span>
                <input
                  type="range"
                  min={12}
                  max={88}
                  value={scanSplit}
                  aria-label="拖动调整文档扫描前后对比比例"
                  onChange={(e) => setScanSplit(Number(e.target.value))}
                  style={{ accentColor: '#5eead4' }}
                />
                <span className="tabular" style={{ fontSize: 11.5, color: '#5eead4', minInlineSize: 34 }}>
                  {scanSplit}%
                </span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 20, marginBlockEnd: 8, color: '#ffffff' }}>拍完即得双层可搜索文档</h3>
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.7)', lineHeight: 1.72 }}>
                  自动裁边校正畸变并去除桌面阴影，支持手写签章、合并拆分与按需拉取的离线文字识别语言包，生成高清文档并同步保存高清扫描图到手机相册。
                </p>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="stage-row-dark">
                  <span>高清黑白增强 + 防盗水印</span>
                  <span className="stage-tag-dark stage-tag-live">
                    <IconCheck size={12} />
                    <span>离线完成</span>
                  </span>
                </div>
                <div className="stage-row-dark">
                  <span>原图无损保留 · 透明中文文字可检索</span>
                  <span className="stage-tag-dark">双层文档</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {mode === 'media' && (
          <div key="media" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stage-tag-dark">
                  <IconMedia size={13} />
                  <span>硬件加速音视频工坊</span>
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {MEDIA_PRESETS.map((preset, idx) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="motion-toggle-btn"
                      style={{
                        minBlockSize: 26,
                        padding: '2px 9px',
                        background: idx === mediaPresetIdx ? '#ffffff' : undefined,
                        color: idx === mediaPresetIdx ? '#111215' : undefined
                      }}
                      onClick={() => setMediaPresetIdx(idx)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'grid', gap: 12, paddingBlock: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: 'rgba(250,250,250,0.58)' }}>原始超清录屏素材</span>
                  <strong className="tabular" style={{ fontSize: 19, color: 'rgba(250,250,250,0.74)' }}>142.0 兆</strong>
                </div>
                <div style={{ blockSize: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
                  <div style={{ width: '100%', blockSize: '100%', background: 'rgba(255,255,255,0.28)' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: '#ffffff', fontWeight: 500 }}>
                    {activeMedia.label}自动反推最优码率
                  </span>
                  <strong className="tabular" style={{ fontSize: 21, color: '#5eead4' }}>
                    {activeMedia.outMB} 兆
                  </strong>
                </div>
                <div style={{ blockSize: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${activeMedia.widthPct}%`,
                      blockSize: '100%',
                      background: '#5eead4',
                      transition: 'width 320ms var(--ease-out)'
                    }}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="stage-tag-dark">系统硬编解码</span>
                <span className="stage-tag-dark">帧级裁剪</span>
                <span className="stage-tag-dark">视频转动图</span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 20, marginBlockEnd: 8, color: '#ffffff' }}>直调硬件管线，轻快不臃肿</h3>
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.7)', lineHeight: 1.72 }}>
                  直接调用安卓系统硬件编解码器并自动适配高动态范围画面色彩映射，轻量化包体即可高速完成目标体积压缩、一键提取纯音频、消除原声与动图制作。
                </p>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="stage-row-dark">
                  <span>体积压缩比</span>
                  <strong className="tabular" style={{ color: '#5eead4' }}>-{activeMedia.ratio}%</strong>
                </div>
                <div className="stage-row-dark">
                  <span>任务完成后自动回收中间缓存</span>
                  <span className="stage-tag-dark stage-tag-live">零膨胀</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {mode === 'vault' && (
          <div key="vault" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="stage-tag-dark stage-tag-live">
                  <IconLock size={13} />
                  <span>端到端离线加密箱</span>
                </span>
                <span style={{ fontSize: 12, color: 'rgba(250,250,250,0.54)' }}>手机电脑双向互通</span>
              </div>
              <div style={{ display: 'grid', gap: 8, paddingBlock: 6 }}>
                <div className="stage-row-dark">
                  <span>加密强度</span>
                  <strong>端到端 256 位认证加密</strong>
                </div>
                <div className="stage-row-dark">
                  <span>口令安全派生</span>
                  <strong>高迭代加盐密钥派生</strong>
                </div>
                <div className="stage-row-dark">
                  <span>网页端解密位置</span>
                  <span className="stage-tag-dark stage-tag-live">纯浏览器本地离线</span>
                </div>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 20, marginBlockEnd: 8, color: '#ffffff' }}>敏感证件与合同，加密后再发出</h3>
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.7)', lineHeight: 1.72 }}>
                  手机端流式封装专属加密包，收件方无需安装任何软件，在电脑浏览器打开流匣官网即可离线输入口令直接解密并自动校验文件未被篡改。
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="stage-tag-dark">局部涂抹打码</span>
                <span className="stage-tag-dark">清除拍摄定位</span>
                <span className="stage-tag-dark">证件防盗水印</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
