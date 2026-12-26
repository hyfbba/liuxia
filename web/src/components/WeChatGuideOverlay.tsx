import { useState } from 'react';
import type { InAppBrowserKind } from '../protocol/ua';
import { copyTextReliable } from '../protocol/clipboard';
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
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'fail'>('idle');

  if (!visible) return null;

  const appName = browserKind === 'qq' ? 'QQ' : '微信';

  const handleCopy = async () => {
    const ok = await copyTextReliable(downloadUrl);
    setCopyStatus(ok ? 'ok' : 'fail');
    if (ok) window.setTimeout(() => setCopyStatus('idle'), 2000);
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
        <button type="button" className="btn btn-primary" onClick={() => void handleCopy()}>
          <IconCopy />
          <span>
            {copyStatus === 'ok'
              ? '已复制官方下载链接'
              : copyStatus === 'fail'
                ? '自动复制受限，请长按上方输入框手动复制'
                : '复制下载链接'}
          </span>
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
