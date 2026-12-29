import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { RoutePath } from './Navbar';
import { IconTransfer } from './Icons';

interface EditorialFooterProps {
  onNavigate: (path: RoutePath, hash?: string, search?: string) => void;
  onTriggerDownload: (url?: string) => void;
  onOpenFeedback?: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

export function EditorialFooter({
  onNavigate,
  onTriggerDownload,
  onOpenFeedback,
  canInstallPwa = false,
  onInstallPwa
}: EditorialFooterProps) {
  const [downloadQrSvg, setDownloadQrSvg] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Route QR through SPA homepage with ?download= so WeChat/QQ scanners automatically see WeChatGuideOverlay
    const dlUrl = `${window.location.origin}/?download=arm64-v8a`;
    QRCode.toString(dlUrl, {
      type: 'svg',
      margin: 1,
      width: 108,
      color: { dark: '#111111', light: '#ffffff' }
    })
      .then(setDownloadQrSvg)
      .catch(() => setDownloadQrSvg(''));
  }, []);

  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <div className="brand-mark" style={{ color: '#ffffff' }}>
              <span className="brand-emblem" style={{ background: '#ffffff', color: '#111111' }}>
                <IconTransfer size={15} />
              </span>
              <span>流匣</span>
            </div>
            <p className="footer-brand-desc">
              手机本地深度处理文档与音视频，电脑打开网页即可局域网满速互传。无广告、轻量化、服务端严格零落盘。
            </p>
          </div>

          <div>
            <div className="footer-col-title">产品体验</div>
            <ul className="footer-link-list">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/');
                  }}
                >
                  产品概览
                </a>
              </li>
              <li>
                <a
                  href="/#capabilities"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/', 'capabilities');
                  }}
                >
                  五大核心能力
                </a>
              </li>
              <li>
                <a
                  href="/#workflow"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/', 'workflow');
                  }}
                >
                  安全传输流程
                </a>
              </li>
              <li>
                <a
                  href="/transfer"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/transfer');
                  }}
                >
                  打开网页互传
                </a>
              </li>
            </ul>
          </div>

          <div>
            <div className="footer-col-title">客户端下载</div>
            <ul className="footer-link-list">
              <li>
                <button type="button" onClick={() => onTriggerDownload('/dl/latest?abi=arm64-v8a')}>
                  安卓主流 64 位版（推荐）
                </button>
              </li>
              <li>
                <button type="button" onClick={() => onTriggerDownload('/dl/latest?abi=armeabi-v7a')}>
                  安卓老机型 32 位兼容版
                </button>
              </li>
              <li>
                <a
                  href="/downloads/liuxia-desktop-v1.0.0-x64-setup.exe"
                  download="liuxia-desktop-v1.0.0-x64-setup.exe"
                >
                  电脑桌面端 · 标准安装版（2.32 MB）
                </a>
              </li>
              <li>
                <a
                  href="/downloads/liuxia-desktop-v1.0.0-x64-portable.zip"
                  download="liuxia-desktop-v1.0.0-x64-portable.zip"
                >
                  电脑桌面端 · 绿色便携版（2.86 MB）
                </a>
              </li>
              <li>
                <a
                  href="/transfer?tool=pdf"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/transfer', undefined, '?tool=pdf');
                  }}
                >
                  纯本地 PDF 与拼长图工坊
                </a>
              </li>
              <li>
                <a
                  href="/transfer?tool=vault"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/transfer', undefined, '?tool=vault');
                  }}
                >
                  网页离线加密箱
                </a>
              </li>
              {canInstallPwa && onInstallPwa && (
                <li>
                  <button type="button" onClick={onInstallPwa}>
                    安装流匣网页桌面版
                  </button>
                </li>
              )}
              {onOpenFeedback && (
                <li>
                  <button type="button" onClick={onOpenFeedback}>
                    问题反馈与功能建议
                  </button>
                </li>
              )}
            </ul>
          </div>

          {downloadQrSvg && (
            <div className="footer-qr-card">
              <div
                role="img"
                dangerouslySetInnerHTML={{ __html: downloadQrSvg }}
                aria-label="手机扫码下载流匣安卓客户端"
              />
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-secondary)' }}>
                手机扫码下载安卓版
              </span>
            </div>
          )}
        </div>

        <div className="footer-bottom">
          <span>流匣 · 跨端文件深度处理与局域网高速互传工作站</span>
          <span>所有跨端传输均采用流式校验，服务端零落盘保存</span>
        </div>
      </div>
    </footer>
  );
}
