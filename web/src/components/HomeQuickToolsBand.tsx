import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { StreamingSha256 } from '../protocol/sha256';
import { formatBytes } from '../protocol/filename';
import { copyTextReliable } from '../protocol/clipboard';
import { FileDropInput } from './FileDropInput';
import { IconCheck, IconLock, IconShield } from './Icons';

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

  const [hashFile, setHashFile] = useState<File | null>(null);
  const [hashHex, setHashHex] = useState('');
  const [hashError, setHashError] = useState('');
  const [hashProgress, setHashProgress] = useState(0);
  const [hashElapsedMs, setHashElapsedMs] = useState<number | null>(null);
  const [hashing, setHashing] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [expectedHash, setExpectedHash] = useState('');
  const hashRunRef = useRef(0);

  const defaultOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://bbaai.top';
  const [qrText, setQrText] = useState(`${defaultOrigin}/transfer`);
  const [qrError, setQrError] = useState('');
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (tab !== 'qr' || !qrCanvasRef.current) return;
    const text = qrText.trim() || defaultOrigin;
    QRCode.toCanvas(qrCanvasRef.current, text, {
      width: 188,
      margin: 2,
      color: { dark: '#0a0a0a', light: '#ffffff' }
    })
      .then(() => setQrError(''))
      .catch(() => setQrError('文本内容超出二维码最大容量，请精简后再生成或保存'));
  }, [tab, qrText, defaultOrigin]);

  const computeSha256 = async (file: File | null) => {
    const runId = ++hashRunRef.current;
    setHashFile(file);
    setHashHex('');
    setHashError('');
    setHashProgress(0);
    setHashElapsedMs(null);
    setCopiedHash(false);
    if (!file) {
      setHashing(false);
      return;
    }
    setHashing(true);
    const t0 = performance.now();
    try {
      const hasher = new StreamingSha256();
      const CHUNK = 4 * 1024 * 1024;
      let offset = 0;
      while (offset < file.size) {
        if (hashRunRef.current !== runId) return;
        const end = Math.min(offset + CHUNK, file.size);
        const buf = new Uint8Array(await file.slice(offset, end).arrayBuffer());
        hasher.update(buf);
        offset = end;
        setHashProgress(file.size > 0 ? offset / file.size : 1);
      }
      if (hashRunRef.current !== runId) return;
      setHashHex(hasher.hex());
      setHashProgress(1);
      setHashElapsedMs(Math.max(1, Math.round(performance.now() - t0)));
    } catch {
      if (hashRunRef.current !== runId) return;
      setHashError('读取本地文件失败，请重新选择文件');
    } finally {
      if (hashRunRef.current === runId) {
        setHashing(false);
      }
    }
  };

  const cleanExpected = expectedHash.trim().toLowerCase();
  const hashCompareState =
    !cleanExpected || !hashHex
      ? 'idle'
      : cleanExpected === hashHex.toLowerCase()
        ? 'match'
        : 'mismatch';

  const downloadQrPng = () => {
    const canvas = qrCanvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `流匣二维码_${Date.now()}.png`;
    a.click();
  };

  return (
    <section id="playground" className="band band-tinted" aria-labelledby="section-playground-title">
      <div className="container">
        <div className="section-header-row" data-reveal="">
          <div>
            <h2 id="section-playground-title" className="section-title">
              免安装，打开网页即用的本地工具
            </h2>
            <p className="section-desc">
              全部运算在浏览器本地完成，不上传任何文件；需要证件加水印或加解密时也可直接打开完整工坊。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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

        <div className="panel" data-reveal="" style={{ padding: 0, overflow: 'hidden' }}>
          <div
            role="tablist"
            aria-label="免安装在线工具切换"
            className="underline-tabs"
            style={{ paddingInline: 20, background: 'var(--surface-console)' }}
          >
            {[
              { id: 'hash' as ToolTab, label: '本地文件 SHA-256 校验' },
              { id: 'qr' as ToolTab, label: '离线二维码生成' },
              { id: 'speed' as ToolTab, label: '局域网直传速率对比' }
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className="underline-tab"
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div style={{ padding: 24 }}>
            {tab === 'hash' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 22, alignItems: 'center' }}>
                <FileDropInput
                  id="home-sha-file"
                  label="选择或拖拽任意大文件流式计算完整性指纹"
                  hint="4 MB 恒定内存流式计算，支持数 GB 大文件且 0 字节上传"
                  file={hashFile}
                  onChange={(f) => void computeSha256(f)}
                />
                <div style={{ display: 'grid', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>SHA-256 摘要输出</strong>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {hashFile && <span className="badge mono">{formatBytes(hashFile.size)}</span>}
                      {hashElapsedMs !== null && (
                        <span className="badge badge-success mono">耗时 {hashElapsedMs} ms</span>
                      )}
                    </div>
                  </div>
                  {hashing && (
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${Math.round(hashProgress * 100)}%` }} />
                    </div>
                  )}
                  <div
                    className="mono"
                    style={{
                      padding: '14px 16px',
                      borderRadius: 'var(--radius-sm)',
                      background: '#09090b',
                      color: hashError ? '#f87171' : hashHex ? '#fafafa' : '#71717a',
                      border: '1px solid #27272a',
                      fontSize: 12.5,
                      minBlockSize: 64,
                      wordBreak: 'break-all'
                    }}
                  >
                    {hashing
                      ? `正在流式计算本地 SHA-256（${Math.round(hashProgress * 100)}%）...`
                      : hashError || hashHex || '选择文件后立即显示 64 位 SHA-256 指纹'}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="input mono"
                      style={{ flex: '1 1 200px', fontSize: 12.5 }}
                      placeholder="粘贴官网或对方提供的预期 SHA-256 一键比对..."
                      value={expectedHash}
                      onChange={(e) => setExpectedHash(e.target.value)}
                      aria-label="预期 SHA-256 校验值"
                    />
                    {hashCompareState === 'match' && <span className="badge badge-success">校验完全一致</span>}
                    {hashCompareState === 'mismatch' && <span className="badge badge-danger">指纹不一致</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={!hashHex || hashing}
                      onClick={() => {
                        void copyTextReliable(hashHex).then((ok) => {
                          if (ok) {
                            setCopiedHash(true);
                            window.setTimeout(() => setCopiedHash(false), 2000);
                          } else {
                            setHashError('当前环境不支持自动复制，请长按或手动选中上方指纹复制');
                          }
                        });
                      }}
                    >
                      <IconCheck size={14} />
                      <span>{copiedHash ? '已复制指纹' : '复制指纹'}</span>
                    </button>
                    <button type="button" className="btn btn-outline btn-sm" onClick={onOpenTransfer}>
                      前往局域网互传
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'qr' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 24, alignItems: 'center' }}>
                <div style={{ display: 'grid', gap: 12 }}>
                  <label htmlFor="home-qr-text" style={{ fontSize: 13.5, fontWeight: 600 }}>
                    输入网址、配对地址或文本（纯浏览器离线渲染）
                  </label>
                  <textarea
                    id="home-qr-text"
                    className="textarea"
                    rows={3}
                    value={qrText}
                    onChange={(e) => setQrText(e.target.value)}
                    placeholder="输入任意网址或文本内容..."
                  />
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(qrError)} onClick={downloadQrPng}>
                      保存 PNG 二维码
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setQrText(window.location.origin + '/transfer')}
                    >
                      填入网页互传地址
                    </button>
                  </div>
                  {qrError && (
                    <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>{qrError}</div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      background: '#ffffff',
                      border: '1px solid var(--border-hairline)'
                    }}
                  >
                    <canvas ref={qrCanvasRef} />
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                    流匣安卓端扫码或系统相机可直接识别
                  </span>
                </div>
              </div>
            )}

            {tab === 'speed' && (
              <div style={{ display: 'grid', gap: 18 }}>
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--ink-primary)' }}>流匣局域网 WebRTC 直连（0 字节服务器流量）</strong>
                    <strong className="mono" style={{ color: 'var(--ink-primary)' }}>~85 MB/s · 1 GB 约 12 秒</strong>
                  </div>
                  <div className="progress-track" style={{ blockSize: 10 }}>
                    <div className="progress-fill" style={{ width: '96%', background: '#0a0a0a' }} />
                  </div>
                </div>

                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--ink-secondary)' }}>聊天软件文件助手（自动压缩画质 + 单文件受限）</span>
                    <span className="mono" style={{ color: 'var(--ink-tertiary)' }}>~4 MB/s · 经第三方服务器</span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 10 }}>
                    <div className="progress-fill" style={{ width: '16%', background: '#a1a1aa' }} />
                  </div>
                </div>

                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--ink-secondary)' }}>普通网盘中转（先上传再下载 + 非会员限速）</span>
                    <span className="mono" style={{ color: 'var(--ink-tertiary)' }}>~0.2 MB/s · 耗时数十分钟</span>
                  </div>
                  <div className="progress-track" style={{ blockSize: 10 }}>
                    <div className="progress-fill" style={{ width: '4%', background: '#d4d4d8' }} />
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 12,
                    paddingTop: 14,
                    borderBlockStart: '1px solid var(--border-hairline)',
                    fontSize: 13,
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <span>默认严格仅局域网直连，不消耗云服务器带宽，不保存任何用户文件。</span>
                  <button type="button" className="btn btn-primary btn-sm" onClick={onOpenTransfer}>
                    打开网页互传
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
