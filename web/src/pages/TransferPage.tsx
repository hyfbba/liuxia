import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  TransferClient,
  type ChannelMode,
  type ChatTextMessage,
  type DiscoveredPeer,
  type FileOffer,
  type IncomingPairRequest,
  type ReceivedFileRecord,
  type TransferProgress
} from '../protocol/transferClient';
import { formatBytes } from '../protocol/filename';
import { ConfirmSaveModal } from '../components/ConfirmSaveModal';
import { VaultDrawer } from '../components/VaultDrawer';
import {
  IconCopy,
  IconDesktop,
  IconFolder,
  IconLock,
  IconPhone,
  IconShield,
  IconTrash,
  IconTransfer
} from '../components/Icons';

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

export function TransferPage() {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 860;
  const [deviceName] = useState(() => (isMobile ? '手机网页端' : '电脑网页端'));
  const [pairCode, setPairCode] = useState('');
  const [qrSvg, setQrSvg] = useState('');
  const [inputCode, setInputCode] = useState('');
  const [peers, setPeers] = useState<DiscoveredPeer[]>([]);
  const [incomingPair, setIncomingPair] = useState<IncomingPairRequest | null>(null);
  const [connected, setConnected] = useState(false);
  const [remoteName, setRemoteName] = useState('');
  const [channelMode, setChannelMode] = useState<ChannelMode>('idle');
  const [pendingOffer, setPendingOffer] = useState<FileOffer | null>(null);
  const [progressMap, setProgressMap] = useState<Record<string, TransferProgress>>({});
  const [receivedList, setReceivedList] = useState<ReceivedFileRecord[]>([]);
  const [messages, setMessages] = useState<ChatTextMessage[]>([]);
  const [draftText, setDraftText] = useState('');
  const [errorTip, setErrorTip] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);

  // Save directory & Delete switches
  const [targetDir, setTargetDir] = useState<FileSystemDirectoryHandle | null>(null);
  const [autoCleanTemp, setAutoCleanTemp] = useState(true);
  const [autoRemoveAfterSend, setAutoRemoveAfterSend] = useState(false);

  const clientRef = useRef<TransferClient | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoCleanTempRef = useRef(autoCleanTemp);
  autoCleanTempRef.current = autoCleanTemp;
  const canPickDirectory = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

  useEffect(() => {
    const client = new TransferClient(deviceName, isMobile ? 'mobile' : 'desktop', {
      onWelcome: ({ pairCode: code }) => {
        setPairCode(code);
        setErrorTip('');
      },
      onPeers: (list) => setPeers(list),
      onPairRequest: (req) => setIncomingPair(req),
      onSessionState: ({ connected: ok, peerName, channelMode: mode }) => {
        setConnected(ok);
        setRemoteName(peerName);
        setChannelMode(mode);
        if (ok) setIncomingPair(null);
      },
      onFileOffer: (offer) => setPendingOffer(offer),
      onProgress: (p) => {
        const key = `${p.transferId}_${p.fileId}`;
        setProgressMap((prev) => ({ ...prev, [key]: p }));
      },
      onFileReceived: (rec) => {
        if (autoCleanTempRef.current && rec.blobUrl) {
          // Release temporary Blob memory shortly after browser save trigger when auto-clean is on
          const urlToFree = rec.blobUrl;
          window.setTimeout(() => URL.revokeObjectURL(urlToFree), 4000);
          setReceivedList((prev) => [{ ...rec, blobUrl: undefined }, ...prev]);
        } else {
          setReceivedList((prev) => [rec, ...prev]);
        }
      },
      onTextMessage: (msg) => {
        setMessages((prev) => [...prev, msg]);
      },
      onError: (msg) => setErrorTip(msg)
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      clientRef.current = null;
    };
  }, [deviceName, isMobile]);

  useEffect(() => {
    if (autoCleanTemp) {
      setReceivedList((prev) =>
        prev.map((rec) => {
          if (rec.blobUrl) URL.revokeObjectURL(rec.blobUrl);
          return rec.blobUrl ? { ...rec, blobUrl: undefined } : rec;
        })
      );
    }
  }, [autoCleanTemp]);

  useEffect(() => {
    if (!pairCode) return;
    const payload = JSON.stringify({
      v: 1,
      origin: window.location.origin,
      code: pairCode
    });
    QRCode.toString(payload, { type: 'svg', margin: 1, width: 176 })
      .then(setQrSvg)
      .catch(() => setQrSvg(''));
  }, [pairCode]);

  const handlePickDirectory = async () => {
    if (!window.showDirectoryPicker) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      setTargetDir(handle);
    } catch {
      // user cancelled
    }
  };

  const handleFilesSelected = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const arr = Array.from(files);
    setErrorTip('');
    await clientRef.current?.sendFiles(arr);
    if (autoRemoveAfterSend && fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleAcceptOffer = async () => {
    if (!pendingOffer) return;
    const offer = pendingOffer;
    setPendingOffer(null);
    await clientRef.current?.acceptOffer(offer, targetDir);
  };

  const handleRejectOffer = async () => {
    if (!pendingOffer) return;
    const id = pendingOffer.transferId;
    setPendingOffer(null);
    await clientRef.current?.rejectOffer(id);
  };

  const handleRemoveReceived = (rec: ReceivedFileRecord) => {
    if (rec.blobUrl) {
      URL.revokeObjectURL(rec.blobUrl);
    }
    setReceivedList((prev) => prev.filter((item) => item.id !== rec.id));
  };

  const handleClearAllRecords = () => {
    receivedList.forEach((rec) => {
      if (rec.blobUrl) URL.revokeObjectURL(rec.blobUrl);
    });
    setReceivedList([]);
    setProgressMap({});
  };

  const handleSendText = async () => {
    if (!draftText.trim()) return;
    await clientRef.current?.sendText(draftText);
    setDraftText('');
  };

  const channelLabel = useMemo(() => {
    switch (channelMode) {
      case 'lan_webrtc':
        return { text: '局域网端到端加密直连（0 字节经过服务器）', tone: 'badge-success' };
      case 'relay_encrypted':
        return { text: '服务器纯内存加密流式转发（0 字节落盘）', tone: 'badge-accent' };
      case 'connecting':
        return { text: '正在协商局域网直连通道...', tone: 'badge-warning' };
      default:
        return { text: '等待设备配对', tone: '' };
    }
  }, [channelMode]);

  const progressItems = Object.values(progressMap);
  const saveLocationLabel = targetDir
    ? `自定义目录：${targetDir.name}`
    : canPickDirectory
      ? '浏览器默认下载目录（点击右侧可指定文件夹）'
      : '浏览器默认下载目录';

  return (
    <main className="band" style={{ paddingBlock: '36px 80px' }}>
      <div className="container">
        <div
          className="hero-enter"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            flexWrap: 'wrap',
            gap: 16,
            marginBlockEnd: 28
          }}
        >
          <div>
            <h1 style={{ fontSize: 'clamp(26px, 3.2vw, 36px)', fontWeight: 400 }}>
              网页跨端互传工作台
            </h1>
            <p style={{ margin: '8px 0 0', color: 'var(--ink-secondary)', fontSize: 15 }}>
              打开流匣安卓端扫码或点击同局域网设备，即可免安装双向互传文件、相册、应用安装包与文字。
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setVaultOpen(true)}>
              <IconLock size={15} />
              <span>离线加解密（.lxvault）</span>
            </button>
            <span className={`badge ${channelLabel.tone}`} style={{ padding: '7px 14px' }}>
              <span className="status-dot status-dot-pulse" />
              <span>{channelLabel.text}</span>
            </span>
          </div>
        </div>

        {errorTip && (
          <div
            role="status"
            className="panel"
            style={{
              marginBlockEnd: 18,
              padding: '12px 16px',
              background: 'var(--danger-tint)',
              borderColor: 'rgba(201,42,42,0.22)',
              color: 'var(--danger)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}
          >
            <span>{errorTip}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErrorTip('')}>
              关闭
            </button>
          </div>
        )}

        {incomingPair && (
          <div
            className="panel"
            style={{
              marginBlockEnd: 18,
              borderColor: 'var(--accent)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12
            }}
          >
            <div>
              <strong>收到配对请求：</strong>
              <span>「{incomingPair.fromName}」请求与当前网页建立加密互传连接</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  clientRef.current?.rejectPair(incomingPair.fromPeerId);
                  setIncomingPair(null);
                }}
              >
                拒绝
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => clientRef.current?.acceptPair(incomingPair.fromPeerId)}
              >
                确认连接
              </button>
            </div>
          </div>
        )}

        <div className="workbench-layout hero-enter hero-enter-delay-1">
          {/* Left Panel: LAN Discovery + Pairing Code + QR */}
          <aside style={{ display: 'grid', gap: 18 }}>
            <section className="panel" aria-labelledby="pair-code-heading">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: 12 }}>
                <h2 id="pair-code-heading" style={{ fontSize: 17 }}>
                  本机配对码
                </h2>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => clientRef.current?.refreshPairCode()}
                >
                  刷新
                </button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 12,
                  paddingBlock: 8
                }}
              >
                <div
                  className="mono"
                  style={{
                    fontSize: 32,
                    fontWeight: 700,
                    letterSpacing: '0.2em',
                    color: 'var(--ink-primary)'
                  }}
                >
                  {pairCode || '------'}
                </div>

                {qrSvg && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 16,
                      border: '1px solid var(--border-hairline)',
                      background: '#ffffff'
                    }}
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                    aria-label="流匣配对二维码"
                  />
                )}

                <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-tertiary)', textAlign: 'center' }}>
                  在流匣安卓端点击「扫码连电脑」或输入上方 6 位码，5 分钟内一次性有效
                </p>
              </div>

              <div style={{ display: 'flex', gap: 8, marginBlockStart: 14 }}>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  className="input mono"
                  placeholder="输入对方 6 位配对码"
                  value={inputCode}
                  onChange={(e) => setInputCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  aria-label="输入对方六位配对码"
                />
                <button
                  type="button"
                  className="btn btn-dark btn-sm"
                  onClick={() => clientRef.current?.requestPairByCode(inputCode)}
                >
                  配对
                </button>
              </div>
            </section>

            <section className="panel" aria-labelledby="lan-peers-heading">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: 12 }}>
                <h2 id="lan-peers-heading" style={{ fontSize: 17 }}>
                  同局域网在线设备
                </h2>
                <span className="badge">{peers.length} 台</span>
              </div>

              {peers.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-tertiary)' }}>
                  暂无其他同网设备。请确保手机与电脑连接同一 Wi-Fi，或直接使用上方 6 位配对码。
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {peers.map((peer) => (
                    <div key={peer.peerId} className="transfer-row">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {peer.deviceType === 'desktop' ? <IconDesktop /> : <IconPhone />}
                        <div>
                          <div style={{ fontWeight: 500 }}>{peer.name}</div>
                          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                            {peer.deviceType === 'android'
                              ? '安卓客户端'
                              : peer.deviceType === 'mobile'
                                ? '手机网页端'
                                : '电脑网页端'}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => clientRef.current?.requestPairByPeer(peer.peerId)}
                      >
                        连接
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="panel" aria-labelledby="storage-controls-heading">
              <h2 id="storage-controls-heading" style={{ fontSize: 17, marginBlockEnd: 12 }}>
                保存位置与清理开关
              </h2>
              <div style={{ display: 'grid', gap: 10 }}>
                <div className="switch-row">
                  <div style={{ minInlineSize: 0 }}>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>接收保存目录</div>
                    <div style={{ fontSize: 13, fontWeight: 500, wordBreak: 'break-all' }}>
                      {saveLocationLabel}
                    </div>
                  </div>
                  {canPickDirectory && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handlePickDirectory}>
                      <IconFolder size={15} />
                      <span>选择</span>
                    </button>
                  )}
                </div>

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div>
                    <div style={{ fontWeight: 500 }}>传输完成自动释放缓存</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>防止网页内存与本地空间堆积</div>
                  </div>
                  <input
                    type="checkbox"
                    {...({ switch: '' } as Record<string, string>)}
                    checked={autoCleanTemp}
                    onChange={(e) => setAutoCleanTemp(e.target.checked)}
                  />
                </label>

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div>
                    <div style={{ fontWeight: 500 }}>发送完成后重置待发列表</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>避免重复误发已传文件</div>
                  </div>
                  <input
                    type="checkbox"
                    {...({ switch: '' } as Record<string, string>)}
                    checked={autoRemoveAfterSend}
                    onChange={(e) => setAutoRemoveAfterSend(e.target.checked)}
                  />
                </label>
              </div>
            </section>
          </aside>

          {/* Right Panel: File Dropzone, Live Transfers, Received List & Clipboard */}
          <div style={{ display: 'grid', gap: 20 }}>
            <section className="panel">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  marginBlockEnd: 16
                }}
              >
                <div>
                  <h2 style={{ fontSize: 18 }}>
                    {connected ? `已连接：${remoteName}` : '等待连接设备'}
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
                    {connected
                      ? '可直接拖拽任意文件发往手机，接收手机文件前将弹窗向你确认保存。'
                      : '请在左侧点击同局域网设备，或用流匣安卓端扫描配对二维码建立加密通道。'}
                  </p>
                </div>

                {connected && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => clientRef.current?.disconnectSession()}
                  >
                    断开连接
                  </button>
                )}
              </div>

              <div
                className={`dropzone ${isDragging ? 'dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  void handleFilesSelected(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => void handleFilesSelected(e.target.files)}
                />
                <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconTransfer size={22} />
                  </span>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>
                    拖拽文件到此处，或点击选择多个文件发送
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>
                    支持照片、视频、文档、压缩包与 APK 安装包，全程零落盘传输并自动校验 SHA-256
                  </div>
                </div>
              </div>

              {/* Clipboard / Quick Text */}
              <div style={{ display: 'flex', gap: 10, marginBlockStart: 16 }}>
                <input
                  type="text"
                  className="input"
                  placeholder="发送链接、验证码或一段文字到对方设备..."
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSendText();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-dark btn-sm"
                  disabled={!connected || !draftText.trim()}
                  onClick={() => void handleSendText()}
                >
                  发送文字
                </button>
              </div>
            </section>

            {/* Active / Recent Transfer Progress */}
            {progressItems.length > 0 && (
              <section className="panel" aria-labelledby="progress-heading">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: 12 }}>
                  <h2 id="progress-heading" style={{ fontSize: 17 }}>
                    传输进度
                  </h2>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProgressMap({})}>
                    清空进度条
                  </button>
                </div>

                <div style={{ display: 'grid', gap: 12 }}>
                  {progressItems.map((p) => {
                    const pct = p.totalBytes > 0 ? Math.min(100, Math.round((p.transferredBytes / p.totalBytes) * 100)) : 100;
                    return (
                      <div key={`${p.transferId}_${p.fileId}`} style={{ display: 'grid', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14 }}>
                          <span style={{ fontWeight: 500 }}>
                            {p.direction === 'send' ? '发送 · ' : '接收 · '}
                            {p.fileName}
                          </span>
                          <span style={{ color: 'var(--ink-tertiary)', whiteSpace: 'nowrap' }}>
                            {p.status === 'done'
                              ? '已完成并校验'
                              : p.status === 'pending'
                                ? '等待对方确认保存'
                                : p.status === 'error'
                                  ? p.error || '校验失败'
                                  : `${pct}% · ${formatBytes(p.bytesPerSec)}/秒`}
                          </span>
                        </div>
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Received Files with Quick Delete Switch */}
            <section className="panel" aria-labelledby="received-heading">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: 12 }}>
                <h2 id="received-heading" style={{ fontSize: 17 }}>
                  已接收文件记录（{receivedList.length}）
                </h2>
                {receivedList.length > 0 && (
                  <button type="button" className="btn btn-danger btn-sm" onClick={handleClearAllRecords}>
                    <IconTrash size={14} />
                    <span>一键清空记录</span>
                  </button>
                )}
              </div>

              {receivedList.length === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink-tertiary)' }}>
                  <IconShield size={16} />
                  <span>暂未收到文件。对方发送文件时将先弹窗由你确认保存并可随时更改保存目录。</span>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {receivedList.map((rec) => (
                    <div key={rec.id} className="transfer-row">
                      <div style={{ minInlineSize: 0 }}>
                        <div style={{ fontWeight: 500, wordBreak: 'break-all' }}>{rec.name}</div>
                        <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                          {formatBytes(rec.size)} · {rec.verified ? 'SHA-256 校验通过' : '校验异常'} ·{' '}
                          {rec.savedToDirectory ? '已直写指定目录' : '已触发浏览器保存'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        {rec.blobUrl && (
                          <a href={rec.blobUrl} download={rec.name} className="btn btn-secondary btn-sm">
                            再次下载
                          </a>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`移除 ${rec.name}`}
                          onClick={() => handleRemoveReceived(rec)}
                        >
                          <IconTrash size={15} />
                          <span>移除</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Clipboard Text History */}
            {messages.length > 0 && (
              <section className="panel" aria-labelledby="clipboard-heading">
                <h2 id="clipboard-heading" style={{ fontSize: 17, marginBlockEnd: 12 }}>
                  双向文字与链接
                </h2>
                <div style={{ display: 'grid', gap: 8 }}>
                  {messages.map((m) => (
                    <div key={m.id} className="transfer-row">
                      <div style={{ minInlineSize: 0 }}>
                        <span className="badge" style={{ marginInlineEnd: 8 }}>
                          {m.sender === 'self' ? '我发出' : '对方发来'}
                        </span>
                        <span style={{ wordBreak: 'break-all' }}>{m.text}</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void navigator.clipboard?.writeText(m.text)}
                      >
                        <IconCopy size={14} />
                        <span>复制</span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {/* Security & Usage Safeguards Card (Balances Desktop Layout Cleanly) */}
            <section className="panel" aria-labelledby="safeguards-heading" style={{ background: 'var(--surface-page)' }}>
              <h2 id="safeguards-heading" style={{ fontSize: 16, marginBlockEnd: 12 }}>
                跨端传输隐私与安全保障
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                <div className="switch-row" style={{ background: '#ffffff', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>同网直连 · 跨网零落盘</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                      同一 Wi-Fi 下走 WebRTC 端到端直连；跨网中继仅用有界内存流式加密转发。
                    </div>
                  </div>
                </div>
                <div className="switch-row" style={{ background: '#ffffff', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>先确认后保存 · 逐块校验</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                      接收前必弹原生确认窗并支持自选目录，写盘后自动比对完整 SHA-256 摘要。
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>

      <ConfirmSaveModal
        offer={pendingOffer}
        saveLocationLabel={saveLocationLabel}
        canPickDirectory={canPickDirectory}
        onPickDirectory={() => void handlePickDirectory()}
        onAccept={() => void handleAcceptOffer()}
        onReject={() => void handleRejectOffer()}
      />

      <VaultDrawer open={vaultOpen} onClose={() => setVaultOpen(false)} />
    </main>
  );
}
