import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { StreamingSha256 } from '../protocol/sha256';
import { formatBytes } from '../protocol/filename';
import { copyTextReliable } from '../protocol/clipboard';
import { inspectPhotoPrivacy, type PhotoPrivacyReport } from '../protocol/photoPrivacy';
import { FileDropInput } from './FileDropInput';
import { IconCheck, IconLock, IconShield, IconSparkClean } from './Icons';

interface HomeQuickToolsBandProps {
  onOpenWatermark: () => void;
  onOpenCompress: () => void;
  onOpenVault: () => void;
  onOpenPdf?: () => void;
  onOpenTransfer: () => void;
  onTrackTool?: (detail: string) => void;
}

type ToolTab = 'privacy' | 'hash' | 'qr' | 'speed';

const QR_STYLES = [
  { id: 'ink', label: '曜石墨黑', color: '#111215' },
  { id: 'celadon', label: '玉瓷黛青', color: '#0f766e' },
  { id: 'terracotta', label: '赤陶暖棕', color: '#9a3412' }
] as const;

function formatDuration(sec: number): string {
  if (sec < 1) return '约 1 秒';
  if (sec < 60) return `约 ${Math.round(sec)} 秒`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (min < 60) return rem > 0 ? `约 ${min} 分 ${rem} 秒` : `约 ${min} 分钟`;
  const hr = Math.floor(min / 60);
  const remM = min % 60;
  return `约 ${hr} 小时 ${remM} 分`;
}

export function HomeQuickToolsBand({
  onOpenWatermark,
  onOpenCompress,
  onOpenVault,
  onOpenPdf,
  onOpenTransfer,
  onTrackTool
}: HomeQuickToolsBandProps) {
  const [tab, setTab] = useState<ToolTab>('privacy');

  // Tool 1: Local photo EXIF/GPS privacy checkup
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoReport, setPhotoReport] = useState<PhotoPrivacyReport | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  // Tool 2: Streaming SHA-256 checksum
  const [hashFile, setHashFile] = useState<File | null>(null);
  const [hashHex, setHashHex] = useState('');
  const [hashError, setHashError] = useState('');
  const [hashProgress, setHashProgress] = useState(0);
  const [hashElapsedMs, setHashElapsedMs] = useState<number | null>(null);
  const [hashing, setHashing] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [expectedHash, setExpectedHash] = useState('');
  const hashRunRef = useRef(0);

  // Tool 3: Offline QR generator with custom style
  const defaultOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://bbaai.top';
  const [qrText, setQrText] = useState(`${defaultOrigin}/transfer`);
  const [qrColor, setQrColor] = useState<string>(QR_STYLES[0].color);
  const [qrError, setQrError] = useState('');
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Tool 4: Interactive transfer speed calculator & browser capability check
  const [simFileMB, setSimFileMB] = useState<number>(1024);

  const browserCaps = useMemo(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { p2p: true, dirPicker: false, hwCrypto: true, cores: 4 };
    }
    return {
      p2p: typeof RTCPeerConnection !== 'undefined',
      dirPicker: typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function',
      hwCrypto: typeof crypto !== 'undefined' && Boolean(crypto.subtle),
      cores: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4
    };
  }, []);

  useEffect(() => {
    if (tab !== 'qr' || !qrCanvasRef.current) return;
    const text = qrText.trim() || defaultOrigin;
    QRCode.toCanvas(qrCanvasRef.current, text, {
      width: 192,
      margin: 2,
      color: { dark: qrColor, light: '#ffffff' }
    })
      .then(() => setQrError(''))
      .catch(() => setQrError('文本内容超出二维码最大容量，请精简后再生成或保存'));
  }, [tab, qrText, qrColor, defaultOrigin]);

  const handleInspectPhoto = async (file: File | null) => {
    setPhotoFile(file);
    setPhotoReport(null);
    if (!file) return;
    setPhotoBusy(true);
    onTrackTool?.('体验照片隐私体检');
    try {
      const rep = await inspectPhotoPrivacy(file);
      setPhotoReport(rep);
    } finally {
      setPhotoBusy(false);
    }
  };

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
    onTrackTool?.('使用本地文件完整性校验');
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
    onTrackTool?.('下载离线二维码');
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `流匣二维码_${Date.now()}.png`;
    a.click();
  };

  const simSizeLabel = simFileMB >= 1024 ? `${(simFileMB / 1024).toFixed(1)} 吉字节` : `${simFileMB} 兆字节`;

  return (
    <section id="playground" className="band band-tinted" aria-labelledby="section-playground-title">
      <div className="container">
        <div className="section-header-row" data-reveal="">
          <div>
            <h2 id="section-playground-title" className="section-title">
              免安装，打开网页即用的本地工具箱
            </h2>
            <p className="section-desc">
              全部运算均在当前浏览器本地执行，绝不上传任何文件；照片去定位、证件水印与离线加密均可直接保存到本机。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                onTrackTool?.('打开证件水印工坊');
                onOpenWatermark();
              }}
            >
              <IconShield size={14} />
              <span>证件水印工坊</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                onTrackTool?.('打开图片净化压缩工坊');
                onOpenCompress();
              }}
            >
              <IconSparkClean size={14} />
              <span>去定位与压缩</span>
            </button>
            {onOpenPdf && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onTrackTool?.('打开本地 PDF 与拼长图工坊');
                  onOpenPdf();
                }}
              >
                <IconShield size={14} />
                <span>PDF / 拼长图</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => {
                onTrackTool?.('打开离线加密箱');
                onOpenVault();
              }}
            >
              <IconLock size={14} />
              <span>离线加密箱</span>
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
              { id: 'privacy' as ToolTab, label: '照片隐私定位体检' },
              { id: 'hash' as ToolTab, label: '大文件完整性校验' },
              { id: 'qr' as ToolTab, label: '离线二维码工坊' },
              { id: 'speed' as ToolTab, label: '直连体检与耗时测算' }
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
            {tab === 'privacy' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 22, alignItems: 'center' }}>
                <FileDropInput
                  id="home-privacy-file"
                  label="拖入任意手机照片，毫秒级检测隐藏拍摄定位与设备信息"
                  hint="仅在浏览器本地读取前段元数据，0 字节上传服务器"
                  accept="image/*"
                  file={photoFile}
                  onChange={(f) => void handleInspectPhoto(f)}
                />

                <div style={{ display: 'grid', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14.5 }}>隐私元数据体检报告</strong>
                    {photoReport && (
                      <span
                        className={`badge ${
                          photoReport.riskLevel === 'high'
                            ? 'badge-danger'
                            : photoReport.riskLevel === 'medium'
                              ? 'badge-warning'
                              : 'badge-success'
                        }`}
                      >
                        {photoReport.riskLevel === 'high'
                          ? '含地理位置定位信息'
                          : photoReport.riskLevel === 'medium'
                            ? '含设备与拍摄时间信息'
                            : '未发现敏感定位元数据'}
                      </span>
                    )}
                  </div>

                  {photoBusy ? (
                    <div className="notice-banner">正在本地解析照片头信息...</div>
                  ) : photoReport ? (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                          gap: 8
                        }}
                      >
                        {[
                          ['图片分辨率', photoReport.width > 0 ? `${photoReport.width} × ${photoReport.height}` : '未识别'],
                          ['文件体积', formatBytes(photoReport.fileSize)],
                          ['拍摄设备', [photoReport.cameraMake, photoReport.cameraModel].filter(Boolean).join(' ') || '无设备标识'],
                          ['拍摄时间', photoReport.dateTimeOriginal || '无原始时间戳']
                        ].map(([k, v]) => (
                          <div
                            key={k}
                            style={{
                              padding: '9px 11px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--surface-console)',
                              border: '1px solid var(--border-hairline)',
                              display: 'grid',
                              gap: 2
                            }}
                          >
                            <span style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>{k}</span>
                            <strong style={{ fontSize: 12.5 }}>{v}</strong>
                          </div>
                        ))}
                      </div>
                      <div
                        className={`notice-banner ${
                          photoReport.riskLevel === 'high'
                            ? 'notice-banner-danger'
                            : photoReport.riskLevel === 'medium'
                              ? 'notice-banner-warning'
                              : 'notice-banner-success'
                        }`}
                      >
                        {photoReport.summary}
                      </div>
                    </>
                  ) : (
                    <div
                      style={{
                        padding: '16px 18px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-console)',
                        border: '1px solid var(--border-hairline)',
                        fontSize: 13,
                        color: 'var(--ink-secondary)',
                        lineHeight: 1.68
                      }}
                    >
                      手机原图往往默认内嵌拍摄经纬度、相机型号与精确拍摄时间。拖入照片即可即时检测，并可一键清除定位信息或叠加证件防盗水印。
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        onTrackTool?.('照片体检跳转净化压缩');
                        onOpenCompress();
                      }}
                    >
                      一键清除定位并压缩保存
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => {
                        onTrackTool?.('照片体检跳转证件水印');
                        onOpenWatermark();
                      }}
                    >
                      给证件加防盗水印
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'hash' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 22, alignItems: 'center' }}>
                <FileDropInput
                  id="home-sha-file"
                  label="选择或拖拽任意大文件流式计算完整性指纹"
                  hint="4 兆恒定内存流式计算，支持数吉字节大文件且 0 字节上传"
                  file={hashFile}
                  onChange={(f) => void computeSha256(f)}
                />
                <div style={{ display: 'grid', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>完整安全指纹输出</strong>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {hashFile && <span className="badge tabular">{formatBytes(hashFile.size)}</span>}
                      {hashElapsedMs !== null && (
                        <span className="badge badge-success tabular">耗时 {hashElapsedMs} 毫秒</span>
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
                      background: '#0d0e11',
                      color: hashError ? '#f87171' : hashHex ? '#fafafa' : '#71717a',
                      border: '1px solid #27272a',
                      fontSize: 12.5,
                      minBlockSize: 64,
                      wordBreak: 'break-all'
                    }}
                  >
                    {hashing
                      ? `正在流式计算本地安全指纹（${Math.round(hashProgress * 100)}%）...`
                      : hashError || hashHex || '选择文件后立即显示 64 位完整性校验指纹'}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="input mono"
                      style={{ flex: '1 1 200px', fontSize: 12.5 }}
                      placeholder="粘贴官网或对方提供的预期指纹一键比对..."
                      value={expectedHash}
                      onChange={(e) => setExpectedHash(e.target.value)}
                      aria-label="预期完整性校验值"
                    />
                    {hashCompareState === 'match' && <span className="badge badge-success">校验完全一致</span>}
                    {hashCompareState === 'mismatch' && <span className="badge badge-danger">指纹不一致</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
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
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12.5, color: 'var(--ink-tertiary)' }}>码点配色：</span>
                    {QR_STYLES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`btn btn-sm ${qrColor === st.color ? 'btn-primary' : 'btn-secondary'}`}
                        onClick={() => setQrColor(st.color)}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(qrError)} onClick={downloadQrPng}>
                      保存高清二维码图片
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setQrText(window.location.origin + '/transfer')}
                    >
                      填入网页互传地址
                    </button>
                  </div>
                  {qrError && <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>{qrError}</div>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 'var(--radius-md)',
                      background: '#ffffff',
                      border: '1px solid var(--border-hairline)',
                      boxShadow: 'var(--shadow-soft)'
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
              <div style={{ display: 'grid', gap: 20 }}>
                {/* Real Browser Capability Checkup */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                  {[
                    { label: '点对点直连能力', ok: browserCaps.p2p, desc: browserCaps.p2p ? '当前浏览器已就绪' : '需升级现代浏览器' },
                    { label: '本地文件夹直写', ok: browserCaps.dirPicker, desc: browserCaps.dirPicker ? '支持自选目录落盘' : '将自动走默认下载' },
                    { label: '硬件加密加速', ok: browserCaps.hwCrypto, desc: browserCaps.hwCrypto ? '支持离线端到端加密' : '需在安全链接下使用' },
                    { label: '并发计算核心', ok: true, desc: `检测到 ${browserCaps.cores} 个逻辑核心` }
                  ].map((cap) => (
                    <div
                      key={cap.label}
                      style={{
                        padding: '11px 13px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-console)',
                        border: '1px solid var(--border-hairline)',
                        display: 'grid',
                        gap: 4
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 600 }}>
                        <span>{cap.label}</span>
                        <span className={`status-dot ${cap.ok ? 'status-dot-live' : ''}`} style={{ color: cap.ok ? 'var(--brand-celadon)' : 'var(--warning)' }} />
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>{cap.desc}</span>
                    </div>
                  ))}
                </div>

                {/* Interactive File Size Transfer Time Estimator */}
                <div style={{ display: 'grid', gap: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <label htmlFor="sim-size-range" style={{ fontSize: 13.5, fontWeight: 600 }}>
                      拖动测算不同体积文件的传输耗时：
                    </label>
                    <span className="badge badge-accent tabular">{simSizeLabel}</span>
                  </div>
                  <input
                    id="sim-size-range"
                    type="range"
                    min={100}
                    max={10240}
                    step={100}
                    value={simFileMB}
                    onChange={(e) => setSimFileMB(Number(e.target.value))}
                  />

                  <div style={{ display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                      <strong style={{ color: 'var(--ink-primary)' }}>流匣千兆局域网直连（0 字节服务器流量）</strong>
                      <strong className="tabular" style={{ color: 'var(--brand-celadon)' }}>
                        约 85 兆/秒 · {formatDuration(simFileMB / 85)}
                      </strong>
                    </div>
                    <div className="progress-track" style={{ blockSize: 10 }}>
                      <div className="progress-fill" style={{ width: '96%', background: 'var(--brand-celadon)' }} />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--ink-secondary)' }}>聊天软件文件助手（压缩画质 + 单文件受限）</span>
                      <span className="tabular" style={{ color: 'var(--ink-tertiary)' }}>
                        约 4 兆/秒 · {formatDuration(simFileMB / 4)}
                      </span>
                    </div>
                    <div className="progress-track" style={{ blockSize: 10 }}>
                      <div className="progress-fill" style={{ width: '16%', background: '#94a3b8' }} />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, gap: 12, flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--ink-secondary)' }}>普通网盘中转（先上传再下载 + 限速）</span>
                      <span className="tabular" style={{ color: 'var(--ink-tertiary)' }}>
                        约 0.2 兆/秒 · {formatDuration(simFileMB / 0.2)}
                      </span>
                    </div>
                    <div className="progress-track" style={{ blockSize: 10 }}>
                      <div className="progress-fill" style={{ width: '4%', background: '#cbd5e1' }} />
                    </div>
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
                    立即打开网页互传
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
