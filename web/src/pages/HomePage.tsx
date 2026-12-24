import type { ReleaseInfo } from '../api/client';
import { formatBytes } from '../protocol/filename';
import type { RoutePath } from '../components/Navbar';
import { DeviceStage } from '../components/DeviceStage';
import {
  IconDownload,
  IconLock,
  IconMedia,
  IconScan,
  IconShield,
  IconSparkClean,
  IconTransfer
} from '../components/Icons';

interface HomePageProps {
  latestRelease: ReleaseInfo | null;
  onNavigate: (path: RoutePath) => void;
  onTriggerDownload: () => void;
}

export function HomePage({ latestRelease, onNavigate, onTriggerDownload }: HomePageProps) {
  const versionText = latestRelease ? `v${latestRelease.versionName}` : 'v1.0.0';
  const sizeText = latestRelease ? formatBytes(latestRelease.fileSize) : '精简轻量化包体';

  return (
    <main className="has-mobile-sticky">
      <section className="hero-band">
        <div className="container">
          <div className="hero-eyebrow">
            <span className="status-dot" style={{ color: 'var(--success)' }} />
            <span>完全开源 · 零广告 · 文件仅传输不落盘服务器</span>
          </div>

          <h1 className="hero-title">手机深度处理，电脑零安装直传。</h1>
          <p className="hero-lead">
            在手机本地完成文档扫描、离线文字识别、硬件音视频压缩与加密封包；电脑打开本网页，与流匣安卓端即刻局域网满速互传相册、文件与应用安装包。
          </p>

          <div className="hero-cta-row">
            <button type="button" className="btn btn-primary" onClick={onTriggerDownload}>
              <IconDownload size={17} />
              <span>下载安卓版（{versionText}）</span>
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('/transfer')}>
              <IconTransfer size={17} />
              <span>打开网页互传</span>
            </button>
          </div>

          <div className="hero-meta-strip">
            <span>主推架构：{latestRelease?.abi || 'arm64-v8a'}</span>
            <span>安装包体积：{sizeText}</span>
            <span>支持安卓 8.0 及以上</span>
            <span>采用 Apache 2.0 开源协议</span>
          </div>

          <DeviceStage />
        </div>
      </section>

      <section className="band band-tinted" aria-labelledby="section-capabilities-title">
        <div className="container">
          <div className="section-header centered">
            <h2 id="section-capabilities-title" className="section-title">
              每一项能力，都围绕真实文件流转打磨
            </h2>
            <p className="section-desc">
              不做冗余花哨的工具拼盘，也不牺牲手机存储空间。所有核心处理离线在本地完成，传完自动回收临时缓存。
            </p>
          </div>

          <div className="bento-grid">
            <article className="bento-card wide">
              <div className="icon-tile">
                <IconTransfer size={22} />
              </div>
              <h3 style={{ fontSize: 22 }}>电脑开网页，手机开应用，局域网满速双向互传</h3>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                同一 Wi-Fi 下自动发现附近设备，通过端到端加密点对点通道直接走内网传输，0 字节经过服务器；遇到跨网络或隔离 Wi-Fi 时自动切入纯内存流式加密转发，依然绝不在服务器保存任何文件。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBlockStart: 4 }}>
                <span className="badge">支持相册、视频、文档与已安装 APK</span>
                <span className="badge">接收前必弹确认保存</span>
                <span className="badge">支持自选保存目录与删除开关</span>
              </div>
            </article>

            <article className="bento-card narrow">
              <div className="icon-tile">
                <IconShield size={22} />
              </div>
              <h3 style={{ fontSize: 22 }}>零落盘隐私架构，开源可逐行审计</h3>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                服务端不建用户文件表、不写临时文件，转发内存严格有界并随传输结束即刻释放；所有端到端加密包（.lxvault）均可在网页端离线解密。
              </p>
            </article>

            <article className="bento-card narrow">
              <div className="icon-tile">
                <IconScan size={22} />
              </div>
              <h3 style={{ fontSize: 22 }}>自研计算视觉扫描与双层 PDF</h3>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                实时四边形边缘检测、八自由度透视拉正、积分图去阴影与高清黑白增强；内建隐私涂抹打码、证件防盗平铺水印、去 EXIF、PDF 合并拆分签章与按需离线文字识别。
              </p>
            </article>

            <article className="bento-card wide">
              <div className="icon-tile">
                <IconMedia size={22} />
              </div>
              <h3 style={{ fontSize: 22 }}>硬件加速音视频工坊，按目标体积精准压缩</h3>
              <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                直接调用系统硬件编解码管线，指定“压到 20 MB 以内”自动反推最优码率；支持帧级缩略图时间轴裁剪、提取纯音频、消除原声与视频转 GIF，并结合后台机型云控保障老旧设备稳定兼容。
              </p>
            </article>

            <article className="bento-card full">
              <div style={{ display: 'grid', gap: 14 }}>
                <div className="icon-tile">
                  <IconSparkClean size={22} />
                </div>
                <h3 style={{ fontSize: 24 }}>克制体量，绝不越用越大</h3>
                <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
                  安装包不塞入臃肿的巨型多架构冗余库，文字识别语言包按需从后台拉取并校验 SHA-256；全链路流式直写不留双份拷贝，内置「存储空间治理」随时一键清空缓存或卸载语言包。
                </p>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBlockStart: 4 }}>
                  <button type="button" className="btn btn-dark" onClick={() => onNavigate('/transfer')}>
                    立即体验网页互传
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => onNavigate('/changelog')}>
                    查看版本校验与开源说明
                  </button>
                </div>
              </div>

              <div className="panel" style={{ background: 'var(--surface-secondary)', boxShadow: 'none' }}>
                <div style={{ display: 'grid', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>当前正式发行版本</strong>
                    <span className="badge badge-accent">{versionText}</span>
                  </div>
                  <div className="transfer-row" style={{ background: '#ffffff' }}>
                    <span style={{ color: 'var(--ink-secondary)' }}>安装包体积</span>
                    <strong>{sizeText}</strong>
                  </div>
                  <div className="transfer-row" style={{ background: '#ffffff' }}>
                    <span style={{ color: 'var(--ink-secondary)' }}>服务器文件留存</span>
                    <strong style={{ color: 'var(--success)' }}>0 字节（纯流式传输）</strong>
                  </div>
                  <div className="transfer-row" style={{ background: '#ffffff' }}>
                    <span style={{ color: 'var(--ink-secondary)' }}>液态玻璃交互</span>
                    <strong>支持安卓 13+ 实时折射</strong>
                  </div>
                  {latestRelease?.sha256 && (
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      <div>SHA-256 校验摘要：</div>
                      <code className="mono">{latestRelease.sha256}</code>
                    </div>
                  )}
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section className="band" aria-labelledby="section-security-title">
        <div className="container">
          <div className="section-header centered">
            <h2 id="section-security-title" className="section-title">
              三步完成跨设备文件互传
            </h2>
            <p className="section-desc">
              无论是办公电脑、家用笔记本还是未安装应用的手机，都能即开即传。
            </p>
          </div>

          <div className="metric-grid">
            <div className="panel">
              <span className="badge badge-accent">第一步</span>
              <h3 style={{ fontSize: 18, marginBlock: '12px 8px' }}>打开网页或流匣安卓端</h3>
              <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)' }}>
                同一 Wi-Fi 自动发现附近设备，跨网络支持扫描二维码或输入 6 位一次性配对码。
              </p>
            </div>
            <div className="panel">
              <span className="badge badge-accent">第二步</span>
              <h3 style={{ fontSize: 18, marginBlock: '12px 8px' }}>确认保存与选择目录</h3>
              <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)' }}>
                接收方先看清文件清单与大小，手动选定保存文件夹并点击确认后才开始推流。
              </p>
            </div>
            <div className="panel">
              <span className="badge badge-accent">第三步</span>
              <h3 style={{ fontSize: 18, marginBlock: '12px 8px' }}>完整性校验与自动清理</h3>
              <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)' }}>
                传完自动比对 SHA-256，临时缓存即刻回收；可一键复制下载链接分享给身边好友。
              </p>
            </div>
            <div className="panel">
              <span className="badge badge-success">
                <IconLock size={13} />
                <span>离线安全</span>
              </span>
              <h3 style={{ fontSize: 18, marginBlock: '12px 8px' }}>加密包网页直解</h3>
              <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)' }}>
                安卓端封装的 AES-256-GCM 加密文件（.lxvault）可直接在网页互传工作台离线解密。
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Dedicated Mobile Sticky Bottom Download Bar */}
      <div className="mobile-sticky-bar" role="region" aria-label="移动端快捷下载栏">
        <div style={{ minInlineSize: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>流匣安卓版 {versionText}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>开源无广告 · {sizeText}</div>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onTriggerDownload}>
          <IconDownload size={15} />
          <span>立即下载</span>
        </button>
      </div>
    </main>
  );
}
