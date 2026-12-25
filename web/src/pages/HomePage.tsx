import { useState } from 'react';
import type { ReleaseInfo } from '../api/client';
import { formatBytes } from '../protocol/filename';
import type { RoutePath } from '../components/Navbar';
import { HeroKineticStage } from '../components/HeroKineticStage';
import { HomeQuickToolsBand } from '../components/HomeQuickToolsBand';
import { ProductMatrixAccordion } from '../components/ProductMatrixAccordion';
import { WatermarkStudioModal } from '../components/WatermarkStudioModal';
import { VaultDrawer } from '../components/VaultDrawer';
import { useScrollReveal } from '../hooks/useScrollReveal';
import {
  IconArrowRight,
  IconCheck,
  IconDesktop,
  IconDownload,
  IconFileText,
  IconFolder,
  IconLayers,
  IconLock,
  IconMedia,
  IconPhone,
  IconScan,
  IconShield,
  IconSliders,
  IconSparkClean,
  IconTransfer,
  IconWifi
} from '../components/Icons';

interface HomePageProps {
  latestRelease: ReleaseInfo | null;
  onNavigate: (path: RoutePath, hash?: string) => void;
  onTriggerDownload: () => void;
}

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: '同网自动发现，跨网扫码即连',
    desc: '电脑打开本网页、手机打开流匣，同一 Wi-Fi 自动发现附近设备；跨网络时扫描二维码或输入 6 位一次性配对码即可建立端到端加密通道。',
    highlight: '同网优先 WebRTC 内网直连，跨网无缝切入纯内存流式加密转发'
  },
  {
    num: '02',
    title: '接收前必弹确认保存与路径选择',
    desc: '对方发送文件时绝不静默落地。接收端先弹出原生确认窗口，完整列出文件名、类型与体积，支持现场更改保存文件夹后再开始推流。',
    highlight: '同名文件自动编号防覆盖，误触或陌生传输可一键拒收'
  },
  {
    num: '03',
    title: 'SHA-256 校验与缓存自动回收',
    desc: '每个文件流式落盘后自动比对完整哈希，发送端仅在收到对方校验确认后才按开关清理临时缓存，让手机和电脑始终保持清爽不膨胀。',
    highlight: '校验失败自动剔除残片文件，全程不在服务器保存任何字节'
  }
];

const CAPABILITY_TILES = [
  { label: '相册原图无损互传', icon: IconTransfer },
  { label: '提取已安装 APK 分享', icon: IconPhone },
  { label: '自定义本地保存目录', icon: IconFolder },
  { label: 'SHA-256 逐块校验', icon: IconShield },
  { label: '透视拉正与去阴影', icon: IconScan },
  { label: '双层可检索 PDF', icon: IconFileText },
  { label: '按需离线文字识别', icon: IconLayers },
  { label: '证件防盗平铺水印', icon: IconCheck },
  { label: '打码与清除 EXIF', icon: IconLock },
  { label: '按目标体积压视频', icon: IconMedia },
  { label: '帧级裁剪与转 GIF', icon: IconSliders },
  { label: '实时折射液态玻璃栏', icon: IconSparkClean }
];

export function HomePage({ latestRelease, onNavigate, onTriggerDownload }: HomePageProps) {
  useScrollReveal('home');
  const [activeStep, setActiveStep] = useState(0);
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);

  const versionText = latestRelease ? `v${latestRelease.versionName}` : 'v1.0.0';
  const sizeText = latestRelease ? formatBytes(latestRelease.fileSize) : '精简轻量化包体';

  const scrollToCapabilities = () => {
    const el = document.getElementById('capabilities');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <main className="has-mobile-sticky">
      {/* Hero Band — Warm Alabaster Editorial Typography + Kinetic Halftone Stage */}
      <section className="hero-band">
        <div className="container">
          <div className="hero-eyebrow hero-enter">
            <span className="status-dot status-dot-pulse" style={{ color: 'var(--accent)' }} />
            <span>纯净无广告 · 手机本地深处理 · 服务端严格零落盘</span>
          </div>

          <h1 className="hero-title hero-enter hero-enter-delay-1">
            <span>跨端直传，本地深耕</span>
            <span className="hero-title-emphasis">手机与电脑之间，文件本该自由</span>
          </h1>

          <p className="hero-lead hero-enter hero-enter-delay-2">
            手机离线完成文档扫描、文字识别与硬件压缩；电脑开网页即与安卓端局域网满速互传相册、文档与 APK。
          </p>

          <div className="hero-cta-row hero-enter hero-enter-delay-3">
            <button type="button" className="btn btn-primary btn-hero" onClick={onTriggerDownload}>
              <span>下载安卓版（{versionText}）</span>
              <IconArrowRight size={15} className="btn-arrow" />
            </button>
            <button
              type="button"
              className="btn btn-outline btn-hero"
              onClick={() => onNavigate('/transfer')}
            >
              <span>打开网页互传</span>
              <IconArrowRight size={15} className="btn-arrow" />
            </button>
            <button type="button" className="btn btn-outline btn-hero" onClick={scrollToCapabilities}>
              <span>探索核心能力</span>
            </button>
          </div>

          <div className="hero-meta-strip hero-enter hero-enter-delay-3">
            <span>主推架构：{latestRelease?.abi || 'arm64-v8a'}</span>
            <span>安装包体积：{sizeText}</span>
            <span>安卓 8.0 及以上</span>
            <span>服务端文件留存：0 字节</span>
          </div>

          <HeroKineticStage />
        </div>
      </section>

      {/* Band 2 — Horizontal Expanding 5-Card Product Matrix */}
      <section id="capabilities" className="band" aria-labelledby="section-matrix-title">
        <div className="container">
          <div className="section-header-row" data-reveal="">
            <div>
              <h2 id="section-matrix-title" className="section-title">
                五大核心模块，覆盖文件全生命周期
              </h2>
              <p className="section-desc">
                不做臃肿工具拼盘，每一项高频处理都在设备本地安静完成，传完即刻回收空间。
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => onNavigate('/transfer')}
            >
              <span>立即前往网页互传</span>
              <IconArrowRight size={14} className="btn-arrow" />
            </button>
          </div>

          <div data-reveal="">
            <ProductMatrixAccordion
              onNavigate={onNavigate}
              onTriggerDownload={onTriggerDownload}
            />
          </div>
        </div>
      </section>

      {/* Band 2.5 — Instant Zero-Upload Interactive Browser Mini-Workbench */}
      <HomeQuickToolsBand
        onOpenWatermark={() => setWatermarkOpen(true)}
        onOpenVault={() => setVaultOpen(true)}
        onOpenTransfer={() => onNavigate('/transfer')}
      />

      {/* Band 3 — Sticky Editorial Split: Zero-Retention Philosophy & 3-Step Transfer */}
      <section id="workflow" className="band band-tinted" aria-labelledby="section-workflow-title">
        <div className="container">
          <div className="section-header centered" data-reveal="">
            <h2 id="section-workflow-title" className="section-title">
              三步安全互传，每一步都清晰可控
            </h2>
            <p className="section-desc">
              从连接发现、确认保存、路径指定到完整哈希校验，所有细节向你透明呈现。
            </p>
          </div>

          <div className="editorial-split">
            <div className="sticky-showcase" data-reveal="">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <span className="badge badge-accent">
                  <IconWifi size={13} />
                  <span>交互式传输流程</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>点击步骤查看细则</span>
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                {WORKFLOW_STEPS.map((step, idx) => {
                  const isCurrent = idx === activeStep;
                  return (
                    <button
                      key={step.num}
                      type="button"
                      className="workflow-step-item"
                      data-active={isCurrent ? 'true' : 'false'}
                      onClick={() => setActiveStep(idx)}
                    >
                      <span className="workflow-step-num">{step.num}</span>
                      <div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--ink-primary)' }}>
                          {step.title}
                        </div>
                        <p style={{ margin: '6px 0 0', fontSize: 13.5, color: 'var(--ink-secondary)', lineHeight: 1.65 }}>
                          {step.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 14,
                  background: 'var(--accent-tint)',
                  color: 'var(--accent)',
                  fontSize: 13,
                  fontWeight: 500,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap'
                }}
              >
                <span>{WORKFLOW_STEPS[activeStep].highlight}</span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onNavigate('/transfer')}
                >
                  <span>体验互传</span>
                  <IconArrowRight size={13} className="btn-arrow" />
                </button>
              </div>
            </div>

            <div className="editorial-story-stack">
              <article className="story-card" data-reveal="">
                <div className="story-card-banner">
                  <div>
                    <span className="badge badge-success">防误存防覆盖</span>
                    <div style={{ fontSize: 19, fontWeight: 600, marginBlockStart: 8 }}>
                      接收前必弹确认保存
                    </div>
                  </div>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconFolder size={20} />
                  </span>
                </div>
                <div className="story-card-body">
                  <p style={{ margin: 0, fontSize: 14.5, color: 'var(--ink-secondary)', lineHeight: 1.72 }}>
                    不管是电脑接收手机照片，还是手机接收电脑文档，正式传输前都会清晰展示文件清单与总大小，由你指定保存文件夹并点击确认保存后才写入磁盘。
                  </p>
                </div>
              </article>

              <article className="story-card" data-reveal="">
                <div className="story-card-banner">
                  <div>
                    <span className="badge badge-accent">纯内存转发</span>
                    <div style={{ fontSize: 19, fontWeight: 600, marginBlockStart: 8 }}>
                      服务器只传输，绝不保存文件
                    </div>
                  </div>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconShield size={20} />
                  </span>
                </div>
                <div className="story-card-body">
                  <p style={{ margin: 0, fontSize: 14.5, color: 'var(--ink-secondary)', lineHeight: 1.72 }}>
                    同一局域网走端到端加密点对点直连；跨网中继时服务器仅以有界内存缓冲区实时流式转发加密分块，不建文件存储表、不写任何临时文件，断开即刻清零。
                  </p>
                </div>
              </article>

              <article className="story-card" data-reveal="">
                <div className="story-card-banner">
                  <div>
                    <span className="badge badge-ember">轻盈不膨胀</span>
                    <div style={{ fontSize: 19, fontWeight: 600, marginBlockStart: 8 }}>
                      删除与自动回收开关
                    </div>
                  </div>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconSparkClean size={20} />
                  </span>
                </div>
                <div className="story-card-body">
                  <p style={{ margin: 0, fontSize: 14.5, color: 'var(--ink-secondary)', lineHeight: 1.72 }}>
                    电脑与手机均内置删除开关和缓存自动释放选项。单次传完自动回收临时内存，也可一键清除历史记录或卸载按需文字识别语言包，长期使用依然轻快。
                  </p>
                </div>
              </article>

              <article className="story-card" data-reveal="">
                <div className="story-card-banner">
                  <div>
                    <span className="badge">一键分享下载</span>
                    <div style={{ fontSize: 19, fontWeight: 600, marginBlockStart: 8 }}>
                      复制链接给好友，微信内自动引导
                    </div>
                  </div>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconDesktop size={20} />
                  </span>
                </div>
                <div className="story-card-body">
                  <p style={{ margin: 0, fontSize: 14.5, color: 'var(--ink-secondary)', lineHeight: 1.72 }}>
                    流匣安卓端内置应用分享卡片，可一键复制官方下载链接发给同事或朋友；若对方在微信或 QQ 内直接点开，网页会自动浮层引导前往系统浏览器高速下载。
                  </p>
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      {/* Band 4 — Full Capability Warm Stone Tile Matrix */}
      <section className="band" aria-labelledby="section-tiles-title">
        <div className="container">
          <div className="section-header centered" data-reveal="">
            <h2 id="section-tiles-title" className="section-title">
              细微之处，皆为真实工作流打磨
            </h2>
            <p className="section-desc">
              从手机系统文件提取到电脑端离线加密校验，常用功能触手可及。
            </p>
          </div>

          <div className="spec-tile-grid" data-reveal="">
            {CAPABILITY_TILES.map((tile) => {
              const TileIcon = tile.icon;
              return (
                <div key={tile.label} className="spec-tile">
                  <span className="spec-tile-icon">
                    <TileIcon size={18} />
                  </span>
                  <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--ink-primary)' }}>
                    {tile.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Band 5 — Editorial Manifesto & Closing CTA */}
      <section className="band band-tinted" aria-labelledby="section-manifesto-title">
        <div className="container">
          <div className="manifesto-wrap" data-reveal="">
            <div className="manifesto-emblem" aria-hidden="true">
              <svg width="128" height="128" viewBox="0 0 128 128" fill="none">
                <circle cx="64" cy="64" r="52" stroke="rgba(17,17,17,0.12)" strokeWidth="1" />
                <g className="manifesto-orbit">
                  <ellipse cx="64" cy="64" rx="46" ry="22" stroke="#007aff" strokeWidth="1.35" />
                  <circle cx="110" cy="64" r="3.8" fill="#10b981" />
                </g>
                <ellipse
                  cx="64"
                  cy="64"
                  rx="22"
                  ry="46"
                  stroke="rgba(17,17,17,0.34)"
                  strokeWidth="1.2"
                  transform="rotate(30 64 64)"
                />
                <circle cx="64" cy="64" r="10" fill="#111111" />
                <circle cx="64" cy="64" r="3.5" fill="#fcfaf8" />
              </svg>
            </div>

            <h2 id="section-manifesto-title" className="section-title">
              工具应当安静、克制、值得托付
            </h2>
            <p className="manifesto-text">
              文件属于你自己，不该被云盘限速，不该被服务器偷偷留存，也不该为了传几张照片而被迫忍受广告与体积膨胀。流匣把复杂留给本地算法与加密协议，把轻盈、速度与秩序交还给你。
            </p>

            <div className="hero-cta-row" style={{ marginBlockStart: 6 }}>
              <button type="button" className="btn btn-primary btn-hero" onClick={onTriggerDownload}>
                <span>立即下载安卓版</span>
                <IconArrowRight size={15} className="btn-arrow" />
              </button>
              <button
                type="button"
                className="btn btn-outline btn-hero"
                onClick={() => onNavigate('/transfer')}
              >
                <span>进入网页互传工作台</span>
                <IconArrowRight size={15} className="btn-arrow" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Dedicated Mobile Sticky Bottom Download Bar */}
      <div className="mobile-sticky-bar" role="region" aria-label="移动端快捷下载栏">
        <div style={{ minInlineSize: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>流匣安卓版 {versionText}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>零落盘无广告 · {sizeText}</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onTriggerDownload}>
          <IconDownload size={15} />
          <span>立即下载</span>
        </button>
      </div>
      <WatermarkStudioModal open={watermarkOpen} connected={false} onClose={() => setWatermarkOpen(false)} />
      <VaultDrawer open={vaultOpen} onClose={() => setVaultOpen(false)} />
    </main>
  );
}
