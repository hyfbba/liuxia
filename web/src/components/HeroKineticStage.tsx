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
  const phaseRef = useRef(0);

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

    // Monochrome silver precision optical dot-matrix on anodized obsidian
    const drawFrame = (t: number) => {
      ctx.clearRect(0, 0, width, height);

      const p = pointerRef.current;
      p.x += (p.tx - p.x) * 0.07;
      p.y += (p.ty - p.y) * 0.07;

      const spacing = width < 640 ? 14 : 12;
      const cols = Math.ceil(width / spacing) + 1;
      const rows = Math.ceil(height / spacing) + 1;

      const cx = width * 0.5;
      const cy = height * 0.5;
      const px = width * p.x;
      const py = height * p.y;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.beginPath();

      for (let r = 0; r < rows; r++) {
        const y = r * spacing;
        const ny = (y - cy) / (height * 0.56);

        for (let c = 0; c < cols; c++) {
          const x = c * spacing;
          const nx = (x - cx) / (width * 0.48);

          const wave = Math.sin(nx * 2.2 - t * 0.55) * 0.22 + Math.cos(ny * 2.1 + t * 0.4) * 0.18;
          const radial = Math.sqrt(nx * nx * 0.72 + ny * ny * 1.05);
          const edgeDensity = Math.min(1, Math.max(0, (radial - 0.18) * 0.85));

          const dx = x - px;
          const dy = y - py;
          const distSq = dx * dx + dy * dy;
          const spotlight = distSq < 32000 ? Math.exp(-distSq / 14000) * 0.55 : 0;

          const density = Math.max(0.08, Math.min(1, 0.22 + edgeDensity * 0.4 + wave * 0.2 + spotlight));
          const radius = spacing * (0.04 + density * 0.14);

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
                    <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.52)' }}>
                      保存目录：桌面 / 流匣接收（接收前已确认）
                    </div>
                  </div>
                  <span className="stage-tag-dark mono">48.6 MB/s</span>
                </div>

                <div className="stage-row-dark">
                  <div>
                    <div style={{ fontWeight: 500 }}>入职材料高清扫描件.pdf</div>
                    <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.5)' }}>
                      4.2 MB · SHA-256 逐块校验通过
                    </div>
                  </div>
                  <span className="stage-tag-dark stage-tag-live">已保存</span>
                </div>

                <div className="stage-row-dark">
                  <div>
                    <div style={{ fontWeight: 500 }}>产品演示视频_压缩版.mp4</div>
                    <div style={{ fontSize: 12, color: 'rgba(250,250,250,0.5)' }}>
                      18.4 MB · 硬件编码压至 20 MB 以内
                    </div>
                  </div>
                  <span className="stage-tag-dark mono">86%</span>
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
              <span style={{ fontSize: 11.5, color: 'rgba(250,250,250,0.52)' }}>
                0 B 服务器流量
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
                <div style={{ fontSize: 11, color: 'rgba(250,250,250,0.5)' }}>手机全品类文件直发</div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>相册原图 · 文档 · 已安装 APK</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>确认保存</span>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>自选目录</span>
                  <span className="stage-tag-dark" style={{ fontSize: 10.5 }}>清缓存</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'rgba(250,250,250,0.54)', paddingInline: 2 }}>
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="stage-tag-dark">
                  <IconScan size={13} />
                  <span>计算视觉扫描引擎</span>
                </span>
                <span style={{ fontSize: 12, color: 'rgba(250,250,250,0.5)' }}>全离线本地运行</span>
              </div>
              <div className="scan-doc-preview" aria-hidden="true">
                <svg width="160" height="122" viewBox="0 0 160 122" fill="none">
                  <rect x="26" y="10" width="108" height="102" rx="6" fill="#18181b" stroke="rgba(255,255,255,0.28)" strokeWidth="1.2" />
                  <path d="M44 34h52M44 50h72M44 66h64M44 82h40" stroke="rgba(255,255,255,0.34)" strokeWidth="1.5" strokeLinecap="round" />
                  <path d="M18 24V10h14M142 24V10h-14M18 98v14h14M142 98v14h-14" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                <div className="scan-laser-line" />
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="stage-tag-dark">四边形边缘检测</span>
                <span className="stage-tag-dark">透视拉正</span>
                <span className="stage-tag-dark">积分图去阴影</span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 20, marginBlockEnd: 8, color: '#ffffff' }}>拍完即得双层可搜索 PDF</h3>
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.68)', lineHeight: 1.72 }}>
                  自动裁边校正畸变并去除桌面阴影，支持手写签章、合并拆分与按需拉取的离线文字识别语言包，识别出的透明文字层可直接复制检索。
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
                  <span>图片层无损保留 · 透明中文可检索</span>
                  <span className="stage-tag-dark">双层 PDF</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {mode === 'media' && (
          <div key="media" className="stage-feature-grid stage-scene">
            <div className="stage-visual-frame">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="stage-tag-dark">
                  <IconMedia size={13} />
                  <span>硬件加速音视频工坊</span>
                </span>
                <span style={{ fontSize: 12, color: 'rgba(250,250,250,0.5)' }}>按目标体积精准压缩</span>
              </div>
              <div style={{ display: 'grid', gap: 12, paddingBlock: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: 'rgba(250,250,250,0.55)' }}>原始 4K 录屏素材</span>
                  <strong className="mono" style={{ fontSize: 19, color: 'rgba(250,250,250,0.72)' }}>142.0 MB</strong>
                </div>
                <div style={{ blockSize: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
                  <div style={{ width: '100%', blockSize: '100%', background: 'rgba(255,255,255,0.28)' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: '#ffffff', fontWeight: 500 }}>设定目标 20 MB 内自动反推码率</span>
                  <strong className="mono" style={{ fontSize: 21, color: '#4ade80' }}>18.6 MB</strong>
                </div>
                <div style={{ blockSize: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
                  <div style={{ width: '14%', blockSize: '100%', background: '#ffffff' }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="stage-tag-dark">系统硬编解码</span>
                <span className="stage-tag-dark">帧级裁剪</span>
                <span className="stage-tag-dark">视频转 GIF</span>
              </div>
            </div>

            <div className="stage-visual-frame">
              <div>
                <h3 style={{ fontSize: 20, marginBlockEnd: 8, color: '#ffffff' }}>直调硬件管线，轻快不臃肿</h3>
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.68)', lineHeight: 1.72 }}>
                  直接调用安卓系统硬件编解码器，轻量化包体即可高速完成目标体积压缩、一键提取纯音频、消除原声与 LZW 动态 GIF 生成。
                </p>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="stage-row-dark">
                  <span>体积压缩比</span>
                  <strong className="mono" style={{ color: '#4ade80' }}>-86.9%</strong>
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
                  <span>端到端加密箱（.lxvault）</span>
                </span>
                <span style={{ fontSize: 12, color: 'rgba(250,250,250,0.5)' }}>手机电脑双向互通</span>
              </div>
              <div style={{ display: 'grid', gap: 8, paddingBlock: 6 }}>
                <div className="stage-row-dark">
                  <span>加密算法</span>
                  <strong className="mono">AES-256-GCM</strong>
                </div>
                <div className="stage-row-dark">
                  <span>口令密钥派生</span>
                  <strong className="mono">PBKDF2-SHA256</strong>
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
                <p style={{ margin: 0, fontSize: 13.5, color: 'rgba(250,250,250,0.68)', lineHeight: 1.72 }}>
                  手机端流式封装 .lxvault 加密包，收件方无需安装软件，在电脑浏览器打开流匣网页互传工作台即可离线输入口令直接解密校验。
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="stage-tag-dark">局部涂抹打码</span>
                <span className="stage-tag-dark">清除 EXIF 定位</span>
                <span className="stage-tag-dark">证件防盗水印</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
