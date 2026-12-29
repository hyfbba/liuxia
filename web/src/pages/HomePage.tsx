import { useState } from 'react';
import type { ReleaseInfo } from '../api/client';
import { formatBytes } from '../protocol/filename';
import type { RoutePath } from '../components/Navbar';
import { HeroKineticStage } from '../components/HeroKineticStage';
import { HomeQuickToolsBand } from '../components/HomeQuickToolsBand';
import { ProductMatrixAccordion } from '../components/ProductMatrixAccordion';
import { ImageCompressModal } from '../components/ImageCompressModal';
import { PdfStudioModal } from '../components/PdfStudioModal';
import { WatermarkStudioModal } from '../components/WatermarkStudioModal';
import { VaultDrawer } from '../components/VaultDrawer';
import { useScrollReveal } from '../hooks/useScrollReveal';
import {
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
  onNavigate: (path: RoutePath, hash?: string, search?: string) => void;
  onTriggerDownload: () => void;
  onTrackTool?: (detail: string) => void;
}

const DESKTOP_SETUP_URL = '/downloads/liuxia-desktop-v1.0.0-x64-setup.exe';
const DESKTOP_PORTABLE_URL = '/downloads/liuxia-desktop-v1.0.0-x64-portable.zip';

const DESKTOP_HIGHLIGHTS = [
  { label: '安装包体积', value: '2.32 MB', note: '原生轻量构建，免额外运行时' },
  { label: '托盘待机内存', value: '约 6 MB', note: '关窗即释渲染进程，常驻无感' },
  { label: '局域网直连', value: '千兆满速', note: '原生加密直传，0 云端流量' },
  { label: '硬盘读写保护', value: '顺序预分配', note: '单次顺序直写，64 MB 断点续传' }
];

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: '同网自动发现，跨网扫码即连',
    desc: '电脑打开本网页、手机打开流匣，同一局域网自动发现附近设备；跨网络时扫描二维码或输入 6 位一次性配对码即可建立端到端加密通道。',
    highlight: '同网优先点对点内网直连，跨网可按需切换纯内存加密转发'
  },
  {
    num: '02',
    title: '接收前必弹确认保存与路径选择',
    desc: '对方发送文件时绝不静默落地。接收端先弹出原生确认窗口，完整列出文件名、类型与体积，支持现场更改保存文件夹后再开始推流。',
    highlight: '同名文件自动编号防覆盖，陌生传输可一键拒收'
  },
  {
    num: '03',
    title: '完整性逐块校验与缓存自动回收',
    desc: '每个文件流式落盘后自动比对完整哈希，发送端仅在收到对方校验确认后才按开关清理临时缓存，让手机和电脑始终保持清爽不膨胀。',
    highlight: '校验失败自动剔除残片文件，全程不在服务器保存任何字节'
  }
];

const CAPABILITY_TILES = [
  { label: '相册原图无损互传', icon: IconTransfer },
  { label: '提取已装安装包分享', icon: IconPhone },
  { label: '自定义本地保存目录', icon: IconFolder },
  { label: '全链路完整性逐块校验', icon: IconShield },
  { label: '透视拉正与去阴影', icon: IconScan },
  { label: '双层可检索高清文档', icon: IconFileText },
  { label: '按需离线文字识别', icon: IconLayers },
  { label: '证件防盗平铺水印', icon: IconCheck },
  { label: '打码与清除拍摄定位', icon: IconLock },
  { label: '按目标体积压视频', icon: IconMedia },
  { label: '帧级裁剪与视频转动图', icon: IconSliders },
  { label: '实时折射液态玻璃底栏', icon: IconSparkClean }
];

function updateSpotlight(e: React.PointerEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  e.currentTarget.style.setProperty('--mx', `${e.clientX - rect.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - rect.top}px`);
}

export function HomePage({ latestRelease, onNavigate, onTriggerDownload, onTrackTool }: HomePageProps) {
  useScrollReveal('home');
  const [activeStep, setActiveStep] = useState(0);
  const [archMode, setArchMode] = useState<'lan' | 'relay'>('lan');
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const [compressOpen, setCompressOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);

  const versionText = latestRelease ? `v${latestRelease.versionName}` : '最新版';
  const sizeText = latestRelease ? formatBytes(latestRelease.fileSize) : '精简轻量化包体';
  const archLabel =
    latestRelease?.abi === 'armeabi-v7a'
      ? '32 位兼容版'
      : latestRelease?.abi === 'universal'
        ? '全架构通用版'
        : '64 位主流版';

  return (
    <main id="main-content" tabIndex={-1} className="has-mobile-sticky">
      {/* Hero Band — Warm Ceramic Architectural Canvas + Anodized Obsidian Instrument Stage */}
      <section className="hero-band">
        <div className="container">
          <h1 className="hero-title hero-enter">
            <span>跨端直传，本地深耕</span>
            <span className="hero-title-sub">手机与电脑之间，文件本该自由</span>
          </h1>

          <p className="hero-lead hero-enter hero-enter-delay-1">
            手机离线完成文档扫描、文字识别与硬件视频压缩；电脑使用轻量原生桌面端或直接打开网页，即可与安卓端局域网满速互传相册、大文件与安装包，服务端严格零落盘。
          </p>

          <div className="hero-cta-row hero-enter hero-enter-delay-2">
            <button type="button" className="btn btn-primary btn-hero" onClick={onTriggerDownload}>
              <IconDownload size={15} />
              <span>下载安卓版（{versionText}）</span>
            </button>
            <a
              href={DESKTOP_SETUP_URL}
              download="liuxia-desktop-v1.0.0-x64-setup.exe"
              className="btn btn-outline btn-hero"
              onClick={() => onTrackTool?.('下载桌面端标准安装版 v1.0.0')}
            >
              <IconDesktop size={15} />
              <span>下载电脑桌面端（v1.0.0）</span>
            </a>
            <button
              type="button"
              className="btn btn-secondary btn-hero"
              onClick={() => onNavigate('/transfer')}
            >
              <span>打开网页互传</span>
            </button>
          </div>

          <div className="hero-meta-strip hero-enter hero-enter-delay-2" role="list" aria-label="客户端关键参数">
            <span className="hero-meta-item" role="listitem">
              安卓 {archLabel} · {sizeText}
            </span>
            <span className="hero-meta-item" role="listitem">
              桌面端 64 位 · 2.32 MB
            </span>
            <span className="hero-meta-item" role="listitem">
              支持安卓 8.0 与 Windows 10/11
            </span>
            <span className="hero-meta-item" role="listitem">
              <span className="status-dot status-dot-live status-dot-pulse" />
              <span>服务器留存 0 字节</span>
            </span>
          </div>

          <HeroKineticStage />
        </div>
      </section>

      {/* Band 1.5 — Native Gigabit Desktop Client Showcase */}
      <section id="desktop" className="band band-tinted" aria-labelledby="section-desktop-title">
        <div className="container">
          <article className="desktop-release-card" data-reveal="">
            <header className="desktop-release-head">
              <div className="desktop-release-badges">
                <span className="badge badge-success">
                  <span className="status-dot status-dot-live" />
                  <span>全新发布 · v1.0.0</span>
                </span>
                <span className="badge">Windows 10 / 11（64 位）</span>
                <span className="badge">10 套同源雅致主题</span>
              </div>
              <h2 id="section-desktop-title" className="section-title" style={{ marginBlockEnd: 8 }}>
                流匣千兆桌面端，专为大文件与常驻体验打造
              </h2>
              <p className="section-desc" style={{ maxInlineSize: 660 }}>
                采用原生底层网络栈与无窗口托盘架构，彻底摆脱浏览器大文件限速与内存膨胀。支持与安卓端高速互传、整文件夹保留结构、剪贴板安全同步、离线加密箱加解密与桌面悬浮拖放小窗。
              </p>
            </header>

            <dl className="desktop-spec-grid">
              {DESKTOP_HIGHLIGHTS.map((item) => (
                <div key={item.label} className="desktop-spec-cell">
                  <dt>{item.label}</dt>
                  <dd className="desktop-spec-value tabular">{item.value}</dd>
                  <dd className="desktop-spec-note">{item.note}</dd>
                </div>
              ))}
            </dl>

            <footer className="desktop-release-footer">
              <div className="desktop-release-actions">
                <a
                  href={DESKTOP_SETUP_URL}
                  download="liuxia-desktop-v1.0.0-x64-setup.exe"
                  className="btn btn-primary"
                  onClick={() => onTrackTool?.('下载桌面端标准安装版 v1.0.0')}
                >
                  <IconDownload size={15} />
                  <span>标准安装版（2.32 MB）</span>
                </a>
                <a
                  href={DESKTOP_PORTABLE_URL}
                  download="liuxia-desktop-v1.0.0-x64-portable.zip"
                  className="btn btn-outline"
                  onClick={() => onTrackTool?.('下载桌面端绿色便携版 v1.0.0')}
                >
                  <IconFolder size={15} />
                  <span>绿色便携压缩包（2.86 MB）</span>
                </a>
              </div>
              <p className="desktop-release-hint">
                便携版解压即用，配置保存在程序目录内不写注册表；同时兼容现有流匣安卓端纯内网高速模式直连。
              </p>
            </footer>
          </article>
        </div>
      </section>

      {/* Band 2 — Horizontal Expanding 5-Module Architectural Matrix */}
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
              打开网页互传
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

      {/* Band 3 — Zero-Upload Instant Browser Local Tools */}
      <HomeQuickToolsBand
        onOpenWatermark={() => setWatermarkOpen(true)}
        onOpenCompress={() => setCompressOpen(true)}
        onOpenPdf={() => setPdfOpen(true)}
        onOpenVault={() => setVaultOpen(true)}
        onOpenTransfer={() => onNavigate('/transfer')}
        onTrackTool={onTrackTool}
      />

      {/* Band 4 — Interactive Zero-Disk Architecture Data-Flow Showcase */}
      <section className="band" aria-labelledby="section-arch-title">
        <div className="container">
          <div className="section-header-row" data-reveal="">
            <div>
              <h2 id="section-arch-title" className="section-title">
                为什么服务器能做到严格零落盘？
              </h2>
              <p className="section-desc">
                点击切换两种传输路径，直观查看每一个数据包如何在设备间流动。
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`btn btn-sm ${archMode === 'lan' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setArchMode('lan')}
              >
                同局域网直连（默认）
              </button>
              <button
                type="button"
                className={`btn btn-sm ${archMode === 'relay' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setArchMode('relay')}
              >
                跨网纯内存加密转发
              </button>
            </div>
          </div>

          <div className="panel" data-reveal="" style={{ background: 'var(--surface-console)', display: 'grid', gap: 18 }}>
            <div className="arch-flow-grid">
              <div className="arch-node">
                <span className="badge badge-accent" style={{ justifySelf: 'start' }}>发送端设备</span>
                <strong style={{ fontSize: 16 }}>流匣安卓端 / 网页工作台</strong>
                <span style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                  本地分片读取并实时计算完整性校验码，不产生双份缓存副本。
                </span>
              </div>

              <div className="arch-node" style={{ borderColor: archMode === 'lan' ? 'var(--brand-celadon)' : 'var(--border-strong)' }}>
                <span className={`badge ${archMode === 'lan' ? 'badge-success' : ''}`} style={{ justifySelf: 'start' }}>
                  {archMode === 'lan' ? '内网直通通道' : '端到端密文内存流'}
                </span>
                <strong style={{ fontSize: 15.5 }}>
                  {archMode === 'lan' ? '路由器局域网直接互通' : '服务端有界内存实时中转'}
                </strong>
                <div className="arch-pipe" aria-hidden="true">
                  <span className="arch-pipe-pulse" />
                </div>
                <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  {archMode === 'lan'
                    ? '仅交换握手信令，文件本体 0 字节经过云服务器，跑满内网真实速率。'
                    : '由收发双方先完成端到端密钥协商，服务器只透传密文、不落盘、断开即清零。'}
                </span>
              </div>

              <div className="arch-node">
                <span className="badge badge-success" style={{ justifySelf: 'start' }}>接收端设备</span>
                <strong style={{ fontSize: 16 }}>确认保存并校验落盘</strong>
                <span style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                  先弹窗核对文件清单与目录，收齐后比对指纹，残缺文件自动拦截清除。
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Band 5 — Sticky Editorial Split: 3-Step Transfer & Guarantees */}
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
                  <span>传输流程说明</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>点击步骤切换细节</span>
              </div>

              <div style={{ display: 'grid', gap: 8 }}>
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
                        <div style={{ fontSize: 15.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                          {step.title}
                        </div>
                        <p style={{ margin: '5px 0 0', fontSize: 13.5, color: 'var(--ink-secondary)', lineHeight: 1.65 }}>
                          {step.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  padding: '13px 15px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface-console)',
                  border: '1px solid var(--border-hairline)',
                  fontSize: 13,
                  color: 'var(--ink-primary)',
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
                  体验互传
                </button>
              </div>
            </div>

            <div className="editorial-story-stack">
              {[
                {
                  badge: '防误存防覆盖',
                  badgeCls: 'badge-success',
                  title: '接收前必弹确认保存',
                  icon: IconFolder,
                  desc: '不管是电脑接收手机照片，还是手机接收电脑文档，正式传输前都会清晰展示文件清单与总大小，由你指定保存文件夹并点击确认保存后才写入磁盘。'
                },
                {
                  badge: '纯内存转发',
                  badgeCls: '',
                  title: '服务器只传输，绝不保存文件',
                  icon: IconShield,
                  desc: '同一局域网走端到端加密点对点直连；跨网中继时服务器仅以有界内存缓冲区实时流式转发加密分块，不建文件存储表、不写临时文件，断开即清零。'
                },
                {
                  badge: '轻盈不膨胀',
                  badgeCls: '',
                  title: '删除与自动回收开关',
                  icon: IconSparkClean,
                  desc: '电脑与手机均内置删除开关和缓存自动释放选项。单次传完自动回收临时内存，也可一键清除历史记录或卸载按需文字识别语言包，长期使用依然轻快。'
                },
                {
                  badge: '一键分享下载',
                  badgeCls: '',
                  title: '复制链接给好友，内置浏览器自动引导',
                  icon: IconDesktop,
                  desc: '流匣安卓端内置应用分享卡片，可一键复制官方下载链接发给同事或朋友；若对方在聊天软件内置窗口直接点开，网页会自动浮层引导前往系统浏览器高速下载。'
                }
              ].map((card) => {
                const CardIcon = card.icon;
                return (
                  <article
                    key={card.title}
                    className="craft-spotlight-card"
                    data-reveal=""
                    onPointerMove={updateSpotlight}
                  >
                    <div className="story-card-head">
                      <div>
                        <span className={`badge ${card.badgeCls}`}>{card.badge}</span>
                        <h3 style={{ fontSize: 18, marginBlockStart: 8 }}>{card.title}</h3>
                      </div>
                      <span className="icon-tile">
                        <CardIcon size={18} />
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)', lineHeight: 1.72 }}>
                      {card.desc}
                    </p>
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Band 6 — Seamless 1px Architectural Hairline Capability Matrix */}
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
                    <TileIcon size={16} />
                  </span>
                  <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink-primary)' }}>
                    {tile.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Band 7 — Focused Closing Manifesto */}
      <section className="band band-tinted" aria-labelledby="section-manifesto-title">
        <div className="container">
          <div className="manifesto-wrap" data-reveal="">
            <h2 id="section-manifesto-title" className="section-title">
              工具应当安静、克制、值得托付
            </h2>
            <p className="manifesto-text">
              文件属于你自己，不该被云盘限速，不该被服务器偷偷留存，也不该为了传几张照片而被迫忍受广告与体积膨胀。流匣把复杂留给本地算法与加密协议，把轻盈、速度与秩序交还给你。
            </p>

            <div className="hero-cta-row" style={{ marginBlockStart: 8 }}>
              <button type="button" className="btn btn-primary btn-hero" onClick={onTriggerDownload}>
                <IconDownload size={15} />
                <span>下载安卓版</span>
              </button>
              <a
                href={DESKTOP_SETUP_URL}
                download="liuxia-desktop-v1.0.0-x64-setup.exe"
                className="btn btn-outline btn-hero"
                onClick={() => onTrackTool?.('底部下载桌面端安装版 v1.0.0')}
              >
                <IconDesktop size={15} />
                <span>下载电脑桌面端</span>
              </a>
              <button
                type="button"
                className="btn btn-secondary btn-hero"
                onClick={() => onNavigate('/transfer')}
              >
                <span>进入网页互传</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="mobile-sticky-bar" role="region" aria-label="移动端快捷下载栏">
        <div style={{ minInlineSize: 0 }}>
          <div style={{ fontSize: 14.5, fontWeight: 600 }}>流匣安卓版 {versionText}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>零落盘无广告 · {sizeText}</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onTriggerDownload}>
          <IconDownload size={14} />
          <span>立即下载</span>
        </button>
      </div>
      <WatermarkStudioModal open={watermarkOpen} connected={false} onClose={() => setWatermarkOpen(false)} />
      <ImageCompressModal open={compressOpen} connected={false} onClose={() => setCompressOpen(false)} />
      <PdfStudioModal open={pdfOpen} connected={false} onClose={() => setPdfOpen(false)} />
      <VaultDrawer open={vaultOpen} onClose={() => setVaultOpen(false)} />
    </main>
  );
}
