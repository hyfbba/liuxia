import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { FileDropInput } from './FileDropInput';
import { IconArrowRight, IconCheck, IconLock, IconShield, IconSparkClean } from './Icons';

interface HomeQuickToolsBandProps {
  onOpenWatermark: () => void;
  onOpenVault: () => void;
  onOpenTransfer: () => void;
}

type ToolTab = 'hash' | 'qr' | 'speed';

export function HomeQuickToolsBand({
  onOpenWatermark,
  onOpenVault,
  onOpenTransfer
}: HomeQuickToolsBandProps) {
  const [tab, setTab] = useState<ToolTab>('hash');

  // Tool 1: Zero-upload local SHA-256 hash verifier
  const [hashFile, setHashFile] = useState<File | null>(null);
  const [hashHex, setHashHex] = useState('');
  const [hashElapsedMs, setHashElapsedMs] = useState<number | null>(null);
  const [hashing, setHashing] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);

  // Tool 2: Offline instant QR generator
  const [qrText, setQrText] = useState('https://bbaai.top/transfer');
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (tab !== 'qr' || !qrCanvasRef.current) return;
    const text = qrText.trim() || 'https://bbaai.top';
    QRCode.toCanvas(qrCanvasRef.current, text, {
      width: 196,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' }
    }).catch(() => {});
  }, [tab, qrText]);

  const computeSha256 = async (file: File | null) => {
    setHashFile(file);
    setHashHex('');
    setHashElapsedMs(null);
    setCopiedHash(false);
    if (!file) return;
    setHashing(true);
    const t0 = performance.now();
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      setHashHex(hex);
      setHashElapsedMs(Math.max(1, Math.round(performance.now() - t0)));
    } catch {
      setHashHex('当前浏览器环境不支持本地 WebCrypto 摘要计算');
    } finally {
      setHashing(false);
    }
  };

  const downloadQrPng = () => {
    const canvas = qrCanvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `流匣二维码_${Date.now()}.png`;
    a.click();
  };

  return (
    <section id="playground" className="band" aria-labelledby="section-playground-title">
      <div className="container">
        <div className="section-header-row" data-reveal="">
          <div>
            <h2 id="section-playground-title" className="section-title">
              免安装，打开官网即可直接使用本地工具
            </h2>
            <p className="section-desc">
              以下全部工具均在您的浏览器本地实时计算，0 字节上传服务器，也可一键打开完整工坊。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenWatermark}>
              <IconShield size={14} />
              <span>证件水印工坊</span>
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={onOpenVault}>
              <IconLock size={14} />
              <span>加密箱加解密</span>
            </button>
          </div>
        </div>

        <div className="panel" data-reveal="" style={{ display: 'grid', gap: 20 }}>
          <div
            role="tablist"
            aria-label="免安装在线工具切换"
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderBlockEnd: '1px solid var(--border-hairline)', paddingBlockEnd: 14 }}
          >
            {[
              { id: 'hash' as ToolTab, label: '本地文件 SHA-256 校验' },
              { id: 'qr' as ToolTab, label: '离线二维码实时生成' },
              { id: 'speed' as ToolTab, label: '局域网直传速度与流量对比' }
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`btn btn-sm ${tab === item.id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          {tab === 'hash' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20, alignItems: 'center' }}>
              <FileDropInput
                id="home-sha-file"
                label="选择或拖拽任意文件校验完整度"
                hint="全程在浏览器本地计算 SHA-256 指纹，不消耗网络流量"
                file={hashFile}
                onChange={(f) => void computeSha256(f)}
              />
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 15 }}>计算结果（SHA-256）</strong>
                  {hashElapsedMs !== null && (
                    <span className="badge badge-success">本地耗时 {hashElapsedMs} 毫秒</span>
                  )}
                </div>
                <div
                  className="mono"
                  style={{
                    padding: '14px 16px',
                    borderRadius: 14,
                    background: 'var(--surface-tile)',
                    border: '1px solid var(--border-hairline)',
                    fontSize: 12.5,
                    color: hashHex ? 'var(--ink-primary)' : 'var(--ink-tertiary)',
                    minBlockSize: 64,
                    wordBreak: 'break-all'
                  }}
                >
                  {hashing ? '正在调用浏览器硬件加密引擎计算...' : hashHex || '选择文件后立即显示 64 位完整性校验指纹'}
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!hashHex || hashing}
                    onClick={() => {
                      navigator.clipboard?.writeText(hashHex);
                      setCopiedHash(true);
                    }}
                  >
                    <IconCheck size={14} />
                    <span>{copiedHash ? '已复制指纹' : '复制指纹'}</span>
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" onClick={onOpenTransfer}>
                    <span>前往局域网互传</span>
                    <IconArrowRight size={13} className="btn-arrow" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'qr' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 22, alignItems: 'center' }}>
              <div style={{ display: 'grid', gap: 12 }}>
                <label htmlFor="home-qr-text" style={{ fontSize: 14, fontWeight: 600 }}>
                  输入网址、Wi-Fi 信息或任意文本（离线实时渲染）
                </label>
                <textarea
                  id="home-qr-text"
                  className="textarea"
                  rows={3}
                  value={qrText}
                  onChange={(e) => setQrText(e.target.value)}
                  placeholder="输入任意网址或文本内容..."
                />
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={downloadQrPng}>
                    <span>保存高清 PNG 二维码</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setQrText(window.location.origin + '/transfer')}
                  >
                    <span>填入网页互传地址</span>
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                <div
                  style={{
                    padding: 14,
                    borderRadius: 20,
                    background: '#ffffff',
                    border: '1px solid var(--border-hairline)',
                    boxShadow: 'var(--shadow-soft)'
                  }}
                >
                  <canvas ref={qrCanvasRef} />
                </div>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  流匣安卓端「扫码连电脑」或任意扫码工具可直接识别
                </span>
              </div>
            </div>
          )}

          {tab === 'speed' && (
            <div style={{ display: 'grid', gap: 16 }}>
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                  <strong style={{ color: 'var(--accent)' }}>流匣局域网 WebRTC / 纯内网直连（0 字节服务器流量）</strong>
                  <strong className="mono" style={{ color: 'var(--accent)' }}>~85 MB/秒 · 1 GB 文件约 12 秒</strong>
                </div>
                <div className="progress-track" style={{ blockSize: 12 }}>
                  <div
                    className="progress-fill"
                    style={{ width: '96%', background: 'linear-gradient(90deg, #007aff, #10b981)' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                  <span style={{ color: 'var(--ink-secondary)' }}>聊天软件文件助手（自动压缩画质 + 单文件限 200MB）</span>
                  <span className="mono" style={{ color: 'var(--ink-tertiary)' }}>~4 MB/秒 · 会上传云端服务器</span>
                </div>
                <div className="progress-track" style={{ blockSize: 12 }}>
                  <div className="progress-fill" style={{ width: '18%', background: '#94a3b8' }} />
                </div>
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                  <span style={{ color: 'var(--ink-secondary)' }}>传统非会员网盘中转（先上传再下载 + 限速）</span>
                  <span className="mono" style={{ color: 'var(--ink-tertiary)' }}>~0.2 MB/秒 · 需等待数十分钟</span>
                </div>
                <div className="progress-track" style={{ blockSize: 12 }}>
                  <div className="progress-fill" style={{ width: '4%', background: '#cbd5e1' }} />
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 12,
                  padding: '12px 16px',
                  borderRadius: 14,
                  background: 'var(--accent-tint)',
                  fontSize: 13
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--accent)', fontWeight: 500 }}>
                  <IconSparkClean size={16} />
                  <span>默认严格仅局域网直连，不偷跑云服务器带宽、绝不保存任何用户文件</span>
                </span>
                <button type="button" className="btn btn-primary btn-sm" onClick={onOpenTransfer}>
                  <span>立即开始局域网直传</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
