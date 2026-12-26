import { useState } from 'react';
import type { InAppBrowserKind } from '../protocol/ua';
import { IconCopy } from './Icons';

interface WeChatGuideOverlayProps {
  visible: boolean;
  browserKind: InAppBrowserKind;
  downloadUrl: string;
  onClose: () => void;
}

export function WeChatGuideOverlay({
  visible,
  browserKind,
  downloadUrl,
  onClose
}: WeChatGuideOverlayProps) {
  const [copied, setCopied] = useState(false);

  if (!visible) return null;

  const appName = browserKind === 'qq' ? 'QQ' : '微信';

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(downloadUrl);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
        return;
      }
    } catch {
      // fall through to execCommand fallback for restricted WeChat/QQ WebViews
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = downloadUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(ok);
      if (ok) window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="wechat-overlay" role="region" aria-label="内置浏览器下载指引">
      <div style={{ textAlign: 'end', paddingInlineEnd: 8 }}>
        <div style={{ fontSize: 24, fontWeight: 700, marginBlockEnd: 8 }}>↗</div>
        <h2 style={{ fontSize: 20, marginBlockEnd: 10 }}>请在系统浏览器中完成下载</h2>
        <p style={{ margin: 0, fontSize: 15, color: 'rgba(255,255,255,0.85)', lineHeight: 1.7 }}>
          {appName} 内置浏览器会拦截安卓 APK 安装包下载。
          <br />
          请点击右上角「更多」按钮，选择「在默认浏览器中打开」即可高速下载安装。
        </p>
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        <input
          type="text"
          readOnly
          value={downloadUrl}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="官方下载链接（可长按手动复制）"
          style={{
            background: 'rgba(255,255,255,0.12)',
            color: '#ffffff',
            border: '1px solid rgba(255,255,255,0.22)',
            borderRadius: 10,
            padding: '10px 12px',
            fontSize: 13
          }}
        />
        <button type="button" className="btn btn-primary" onClick={handleCopy}>
          <IconCopy />
          <span>{copied ? '已复制官方下载链接' : '复制下载链接'}</span>
        </button>
        <button
          type="button"
          className="btn"
          style={{ background: 'rgba(255,255,255,0.16)', color: '#ffffff' }}
          onClick={onClose}
        >
          我知道了
        </button>
      </div>
    </div>
  );
}
