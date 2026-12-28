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
import { copyTextReliable } from '../protocol/clipboard';
import {
  collectDroppedFilesAndFolders,
  createStoredZipBlob,
  packageFolderFilesAsZip
} from '../protocol/localZip';
import {
  appendTransferHistory,
  clearTransferHistory,
  getAutoAcceptTrusted,
  getTransferHistory,
  getTrustedPeers,
  removeTransferHistory,
  setAutoAcceptTrusted,
  trustPeer,
  untrustPeer,
  type PersistedTransferRecord,
  type TrustedPeerRecord
} from '../protocol/transferStorage';
import { sendVisitBeacon } from '../protocol/telemetryBeacon';
import { ConfirmSaveModal } from '../components/ConfirmSaveModal';
import { ImageCompressModal } from '../components/ImageCompressModal';
import { PdfStudioModal } from '../components/PdfStudioModal';
import { VaultDrawer } from '../components/VaultDrawer';
import { WatermarkStudioModal } from '../components/WatermarkStudioModal';
import {
  IconClose,
  IconCopy,
  IconDesktop,
  IconDownload,
  IconFileText,
  IconFolder,
  IconLock,
  IconPhone,
  IconShield,
  IconTrash,
  IconTransfer,
  IconWifi
} from '../components/Icons';

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

function detectRealDeviceName(isMobile: boolean): string {
  if (typeof navigator === 'undefined') return isMobile ? '手机网页端' : '电脑网页端';
  const ua = navigator.userAgent || '';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Macintosh|Mac OS/i.test(ua)
      ? 'macOS'
      : /iPhone|iPad/i.test(ua)
        ? 'iPhone'
        : /Android/i.test(ua)
          ? 'Android'
          : /Linux/i.test(ua)
            ? 'Linux'
            : isMobile
              ? '手机'
              : '电脑';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : '浏览器';
  return `${os} · ${browser}`;
}

function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

export function TransferPage({
  search = '',
  navTick = 0,
  onOpenFeedback
}: {
  search?: string;
  navTick?: number;
  onOpenFeedback?: () => void;
} = {}) {
  const isMobile = isMobileUserAgent();
  const [deviceName] = useState(() => detectRealDeviceName(isMobile));
  const [pairCode, setPairCode] = useState('');
  const [pairExpiresAt, setPairExpiresAt] = useState(0);
  const [pairRemainingSec, setPairRemainingSec] = useState(0);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [qrSvg, setQrSvg] = useState('');
  const [inputCode, setInputCode] = useState(() => {
    if (typeof window === 'undefined') return '';
    return (new URLSearchParams(window.location.search).get('code') || '').replace(/\D/g, '').slice(0, 6);
  });
  const [peers, setPeers] = useState<DiscoveredPeer[]>([]);
  const [incomingPair, setIncomingPair] = useState<IncomingPairRequest | null>(null);
  const [connected, setConnected] = useState(false);
  const [remoteName, setRemoteName] = useState('');
  const [remoteDeviceType, setRemoteDeviceType] = useState('');
  const [channelMode, setChannelMode] = useState<ChannelMode>('idle');
  const [serverRelayBytes, setServerRelayBytes] = useState(0);
  const [strictLanOnly, setStrictLanOnly] = useState(true);
  const [pendingOffer, setPendingOffer] = useState<FileOffer | null>(null);
  const [progressMap, setProgressMap] = useState<Record<string, TransferProgress>>({});
  const [receivedList, setReceivedList] = useState<ReceivedFileRecord[]>([]);
  const [messages, setMessages] = useState<ChatTextMessage[]>([]);
  const [draftText, setDraftText] = useState('');
  const [errorTip, setErrorTip] = useState('');
  const [icePathSummary, setIcePathSummary] = useState('');
  const [lanTurboUrl, setLanTurboUrl] = useState('');
  const [lanTurboLoading, setLanTurboLoading] = useState(false);
  const [copiedLanTurbo, setCopiedLanTurbo] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('tool') === 'vault';
  });
  const [watermarkOpen, setWatermarkOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('tool') === 'watermark';
  });
  const [compressOpen, setCompressOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('tool') === 'compress';
  });
  const [pdfOpen, setPdfOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('tool') === 'pdf';
  });
  const [trustedPeers, setTrustedPeers] = useState<TrustedPeerRecord[]>(() => getTrustedPeers());
  const [autoAcceptTrusted, setAutoAcceptTrustedState] = useState<boolean>(() => getAutoAcceptTrusted());
  const [historyList, setHistoryList] = useState<PersistedTransferRecord[]>(() => getTransferHistory());
  const [recordTab, setRecordTab] = useState<'session' | 'history'>('session');
  const [pastedQueue, setPastedQueue] = useState<File[]>([]);
  const [packingStatus, setPackingStatus] = useState('');
  const [batchZipping, setBatchZipping] = useState(false);
  const [previewRec, setPreviewRec] = useState<ReceivedFileRecord | null>(null);

  // Save directory & Delete switches
  const [targetDir, setTargetDir] = useState<FileSystemDirectoryHandle | null>(null);
  const [autoCleanTemp, setAutoCleanTemp] = useState(true);
  const [autoRemoveAfterSend, setAutoRemoveAfterSend] = useState(false);

  const clientRef = useRef<TransferClient | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);
  const sentFilesCacheRef = useRef<Map<string, File[]>>(new Map());
  const autoCleanTempRef = useRef(autoCleanTemp);
  const autoRemoveAfterSendRef = useRef(autoRemoveAfterSend);
  const autoAcceptTrustedRef = useRef(autoAcceptTrusted);
  const trustedKeysRef = useRef<Set<string>>(new Set(trustedPeers.map((p) => p.clientKey)));
  const connectedRef = useRef(connected);
  const remoteNameRef = useRef(remoteName);
  const autoPairedInviteRef = useRef(false);
  const revokeTimersRef = useRef<number[]>([]);
  const liveBlobUrlsRef = useRef<Set<string>>(new Set());
  autoCleanTempRef.current = autoCleanTemp;
  autoRemoveAfterSendRef.current = autoRemoveAfterSend;
  autoAcceptTrustedRef.current = autoAcceptTrusted;
  trustedKeysRef.current = new Set(trustedPeers.map((p) => p.clientKey));
  connectedRef.current = connected;
  remoteNameRef.current = remoteName;
  const canPickDirectory = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

  useEffect(() => {
    const queryStr = search || (typeof window !== 'undefined' ? window.location.search : '');
    const tool = new URLSearchParams(queryStr).get('tool');
    if (tool === 'vault') setVaultOpen(true);
    else if (tool === 'watermark') setWatermarkOpen(true);
    else if (tool === 'compress') setCompressOpen(true);
    else if (tool === 'pdf') setPdfOpen(true);
  }, [search, navTick]);

  // Native <dialog> lightbox lifecycle + light-dismiss fallback
  useEffect(() => {
    const el = lightboxRef.current;
    if (!el) return;
    if (previewRec && !el.open) {
      el.showModal();
    } else if (!previewRec && el.open) {
      el.close();
    }
  }, [previewRec]);

  useEffect(() => {
    const el = lightboxRef.current;
    if (!el) return;
    const onNativeClose = () => setPreviewRec(null);
    el.addEventListener('close', onNativeClose);
    if ('closedBy' in HTMLDialogElement.prototype) {
      return () => el.removeEventListener('close', onNativeClose);
    }
    let downOutside = false;
    const isOut = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      downOutside = isOut(e);
    };
    const onUp = (e: PointerEvent) => {
      if (downOutside && isOut(e) && el.open) el.close();
      downOutside = false;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('close', onNativeClose);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
  }, []);

  // Global Ctrl+V clipboard paste to instantly send screenshots or copied files
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const cd = e.clipboardData;
      if (!cd) return;
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      const pastedFiles: File[] = [];
      for (const item of Array.from(cd.items || [])) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) {
            if (f.name && f.name !== 'image.png') {
              pastedFiles.push(f);
            } else {
              const ext = (f.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
              const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
              pastedFiles.push(new File([f], `剪贴板截图_${stamp}.${ext}`, { type: f.type || 'image/png' }));
            }
          }
        }
      }
      if (pastedFiles.length === 0) return;
      if (isTextInput && pastedFiles.every((f) => !f.type.startsWith('image/'))) return;
      e.preventDefault();
      if (connectedRef.current) {
        sendVisitBeacon('/transfer', 'tool_use', '快捷键粘贴发送剪贴板文件');
        void handleFilesSelected(pastedFiles);
      } else {
        setPastedQueue((prev) => [...prev, ...pastedFiles].slice(0, 20));
        setPackingStatus(`已从剪贴板暂存 ${pastedFiles.length} 个文件，完成设备配对后可一键发出`);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  useEffect(() => {
    const client = new TransferClient(deviceName, isMobile ? 'mobile' : 'desktop', {
      onWelcome: ({ pairCode: code, pairExpiresAt: exp }) => {
        setPairCode(code);
        setPairExpiresAt(exp);
        setErrorTip('');
        if (!autoPairedInviteRef.current && typeof window !== 'undefined') {
          const inviteCode = (new URLSearchParams(window.location.search).get('code') || '').replace(/\D/g, '').slice(0, 6);
          if (inviteCode.length === 6 && inviteCode !== code) {
            autoPairedInviteRef.current = true;
            client.requestPairByCode(inviteCode);
          }
        }
      },
      onPeers: (list) => setPeers(list),
      onPairRequest: (req) => {
        if (autoAcceptTrustedRef.current && req.fromClientKey && trustedKeysRef.current.has(req.fromClientKey)) {
          client.acceptPair(req.fromPeerId);
          return;
        }
        setIncomingPair(req);
      },
      onSessionState: ({
        connected: ok,
        peerName,
        remoteDeviceType: devType,
        remoteClientKey,
        channelMode: mode,
        serverRelayBytes: relayBytes,
        icePathSummary: icePath
      }) => {
        setConnected(ok);
        setRemoteName(peerName);
        setRemoteDeviceType(devType || '');
        setChannelMode(mode);
        setServerRelayBytes(relayBytes);
        setIcePathSummary(icePath || '');
        if (ok) {
          setIncomingPair(null);
          setErrorTip('');
          if (remoteClientKey) {
            setTrustedPeers(trustPeer(remoteClientKey, peerName, devType || 'android'));
          }
        } else {
          setPendingOffer(null);
          setLanTurboUrl('');
          setLanTurboLoading(false);
          setIcePathSummary('');
          setRemoteDeviceType('');
        }
      },
      onLanTurboInfo: (info) => {
        setLanTurboLoading(false);
        setLanTurboUrl(info.url || '');
        if (info.url) {
          setErrorTip('');
        } else if (info.error) {
          setErrorTip(info.error);
        }
      },
      onFileOffer: (offer) => setPendingOffer(offer),
      onOfferCancelled: (tid) => {
        setPendingOffer((prev) => (prev?.transferId === tid ? null : prev));
      },
      onProgress: (p) => {
        const key = `${p.transferId}_${p.fileId}`;
        setProgressMap((prev) => ({ ...prev, [key]: p }));
        if (p.direction === 'send' && p.status === 'done' && p.verified === true) {
          setHistoryList(
            appendTransferHistory({
              id: `tx_${p.transferId}_${p.fileId}`,
              name: p.fileName,
              size: p.totalBytes,
              direction: 'send',
              peerName: remoteNameRef.current || '对端设备',
              verified: true,
              timestamp: Date.now()
            })
          );
          if (autoRemoveAfterSendRef.current) {
            const tid = window.setTimeout(() => {
              setProgressMap((prev) => {
                const cur = prev[key];
                if (!cur || cur.status !== 'done' || !cur.verified) return prev;
                const next = { ...prev };
                delete next[key];
                return next;
              });
            }, 1200);
            revokeTimersRef.current.push(tid);
          }
        }
      },
      onFileReceived: (rec) => {
        if (rec.blobUrl) {
          liveBlobUrlsRef.current.add(rec.blobUrl);
        }
        setHistoryList(
          appendTransferHistory({
            id: `rx_${rec.id}`,
            name: rec.name,
            size: rec.size,
            direction: 'receive',
            peerName: remoteNameRef.current || '对端设备',
            verified: rec.verified,
            timestamp: rec.receivedAt || Date.now()
          })
        );
        // Keep Blob URL alive long enough (10 min) so Chrome/Safari/mobile never truncate multi-hundred-MB downloads!
        if (autoCleanTempRef.current && rec.blobUrl) {
          const urlToFree = rec.blobUrl;
          const tid = window.setTimeout(() => {
            URL.revokeObjectURL(urlToFree);
            liveBlobUrlsRef.current.delete(urlToFree);
            setReceivedList((prev) =>
              prev.map((item) => (item.blobUrl === urlToFree ? { ...item, blobUrl: undefined } : item))
            );
          }, 10 * 60 * 1000);
          revokeTimersRef.current.push(tid);
        }
        setReceivedList((prev) => [rec, ...prev]);
      },
      onTextMessage: (msg) => {
        setMessages((prev) => [...prev, msg]);
      },
      onError: (msg) => setErrorTip(msg)
    });
    client.setStrictLanOnly(true);
    clientRef.current = client;
    client.connect();

    const handleBeforeUnload = () => {
      client.disconnect();
    };
    const handlePageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) {
        client.disconnect();
      }
    };
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && clientRef.current === client) {
        client.connect(window.location.origin, { preserveTransport: true });
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      revokeTimersRef.current.forEach((t) => window.clearTimeout(t));
      revokeTimersRef.current = [];
      liveBlobUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      liveBlobUrlsRef.current.clear();
      client.disconnect();
      clientRef.current = null;
    };
  }, [deviceName, isMobile]);

  useEffect(() => {
    clientRef.current?.setStrictLanOnly(strictLanOnly);
  }, [strictLanOnly]);

  useEffect(() => {
    if (!pairExpiresAt) {
      setPairRemainingSec(0);
      return;
    }
    let refreshedThisExpiry = false;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((pairExpiresAt - Date.now()) / 1000));
      setPairRemainingSec(rem);
      if (rem === 0 && !connected && !refreshedThisExpiry) {
        refreshedThisExpiry = true;
        clientRef.current?.refreshPairCode();
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [pairExpiresAt, connected]);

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
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setErrorTip('');
    try {
      const tid = await clientRef.current?.sendFiles(arr);
      if (tid) {
        sentFilesCacheRef.current.set(tid, arr);
        if (sentFilesCacheRef.current.size > 16) {
          const oldest = sentFilesCacheRef.current.keys().next().value;
          if (oldest) sentFilesCacheRef.current.delete(oldest);
        }
      }
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '发送文件失败，请检查设备连接');
    }
  };

  const handleFolderSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    if (folderInputRef.current) folderInputRef.current.value = '';
    const firstRel = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const folderName = firstRel.split('/')[0] || '流匣文件夹';
    setPackingStatus(`正在本地流式打包文件夹「${folderName}」（共 ${list.length} 个文件）...`);
    setErrorTip('');
    try {
      const zipFile = await packageFolderFilesAsZip(
        folderName,
        list.map((f) => ({
          path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          file: f
        }))
      );
      setPackingStatus(`已打包为 ${zipFile.name}（${formatBytes(zipFile.size)}）`);
      sendVisitBeacon('/transfer', 'tool_use', '整文件夹本地打包互传');
      if (connectedRef.current) {
        await handleFilesSelected([zipFile]);
      } else {
        setPastedQueue((prev) => [...prev, zipFile]);
      }
    } catch (err) {
      setPackingStatus('');
      setErrorTip(err instanceof Error ? err.message : '文件夹本地打包失败');
    }
  };

  const handleDropDataTransfer = async (dt: DataTransfer) => {
    setPackingStatus('正在解析拖入的文件与文件夹...');
    setErrorTip('');
    try {
      const { files, folderCount } = await collectDroppedFilesAndFolders(dt);
      setPackingStatus(folderCount > 0 ? `已自动将 ${folderCount} 个文件夹本地打包为压缩包` : '');
      if (files.length === 0) return;
      if (connectedRef.current) {
        await handleFilesSelected(files);
      } else {
        setPastedQueue((prev) => [...prev, ...files].slice(0, 20));
        setPackingStatus(`已暂存 ${files.length} 个拖入项目，配对后可一键发出`);
      }
    } catch (err) {
      setPackingStatus('');
      setErrorTip(err instanceof Error ? err.message : '读取拖入内容失败');
    }
  };

  const handleDownloadAllReceivedZip = async () => {
    const downloadable = receivedList.filter((r) => Boolean(r.blobUrl));
    if (downloadable.length < 2) return;
    setBatchZipping(true);
    setErrorTip('');
    try {
      const entries = await Promise.all(
        downloadable.map(async (rec) => {
          const resp = await fetch(rec.blobUrl!);
          const buf = new Uint8Array(await resp.arrayBuffer());
          return { path: rec.name, data: buf };
        })
      );
      const blob = createStoredZipBlob(entries);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `流匣批量保存_${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      sendVisitBeacon('/transfer', 'tool_use', '收件区一键打包下载全部');
    } catch {
      setErrorTip('打包保存失败，部分临时缓存可能已被释放，请点击单个文件重新保存');
    } finally {
      setBatchZipping(false);
    }
  };

  const handleAcceptOffer = async () => {
    if (!pendingOffer) return;
    const offer = pendingOffer;
    setPendingOffer(null);
    try {
      await clientRef.current?.acceptOffer(offer, targetDir);
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '确认接收失败，传输通道可能已断开');
    }
  };

  const handleAcceptOfferLanTurbo = async () => {
    if (!pendingOffer) return;
    const id = pendingOffer.transferId;
    setPendingOffer(null);
    try {
      await clientRef.current?.acceptOfferViaLanTurbo(id);
    } catch {
      // ignore if transport already closed
    }
  };

  const handleRejectOffer = async () => {
    if (!pendingOffer) return;
    const id = pendingOffer.transferId;
    setPendingOffer(null);
    try {
      await clientRef.current?.rejectOffer(id);
    } catch {
      // ignore if transport already closed
    }
  };

  const handleRemoveReceived = (rec: ReceivedFileRecord) => {
    if (rec.blobUrl) {
      URL.revokeObjectURL(rec.blobUrl);
      liveBlobUrlsRef.current.delete(rec.blobUrl);
    }
    setReceivedList((prev) => prev.filter((item) => item.id !== rec.id));
  };

  const handleClearAllRecords = () => {
    receivedList.forEach((rec) => {
      if (rec.blobUrl) {
        URL.revokeObjectURL(rec.blobUrl);
        liveBlobUrlsRef.current.delete(rec.blobUrl);
      }
    });
    setReceivedList([]);
    setProgressMap({});
  };

  const handleSendText = async () => {
    if (!connected || !draftText.trim()) return;
    try {
      await clientRef.current?.sendText(draftText);
      setDraftText('');
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : '发送文字失败，请检查设备连接');
    }
  };

  const channelLabel = useMemo(() => {
    switch (channelMode) {
      case 'lan_webrtc':
        return {
          text: icePathSummary
            ? `局域网直连（0 B 服务器流量 · ${icePathSummary}）`
            : '局域网直连（已耗服务器流量：0 B）',
          tone: 'badge-success'
        };
      case 'relay_encrypted':
        return {
          text: `跨网纯内存加密转发（服务器流量：${formatBytes(serverRelayBytes)} · 0 落盘）`,
          tone: 'badge-accent'
        };
      case 'lan_failed':
        return { text: '未打通局域网直连 · 已拦截服务器流量', tone: 'badge-warning' };
      case 'connecting':
        return { text: '正在协商局域网点对点直连...', tone: 'badge-warning' };
      default:
        return { text: '等待设备配对（默认 0 服务器流量）', tone: '' };
    }
  }, [channelMode, serverRelayBytes, icePathSummary]);

  const progressItems = Object.values(progressMap);
  const saveLocationLabel = targetDir
    ? `自定义目录：${targetDir.name}`
    : canPickDirectory
      ? '浏览器默认下载目录（点击右侧可指定文件夹）'
      : '浏览器默认下载目录';

  return (
    <main id="main-content" tabIndex={-1} className="band" style={{ paddingBlock: '36px 80px' }}>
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
            <h1 style={{ fontSize: 'clamp(26px, 3.2vw, 36px)', fontWeight: 600 }}>
              网页跨端互传工作台
            </h1>
            <p style={{ margin: '8px 0 0', color: 'var(--ink-secondary)', fontSize: 15 }}>
              支持电脑网页 ↔ 手机网页、电脑网页 ↔ 安卓流匣，同一 Wi-Fi 优先点对点直连不耗服务器流量。
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setWatermarkOpen(true);
                sendVisitBeacon('/transfer', 'tool_use', '使用证件加水印工具');
              }}
            >
              <IconShield size={15} />
              <span>证件加水印 / 存本地</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setCompressOpen(true);
                sendVisitBeacon('/transfer', 'tool_use', '使用图片隐私清理与压缩');
              }}
            >
              <IconShield size={15} />
              <span>图片去 EXIF / 压缩</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setPdfOpen(true);
                sendVisitBeacon('/transfer', 'tool_use', '使用本地 PDF 与拼长图工坊');
              }}
            >
              <IconFileText size={15} />
              <span>PDF / 拼长图</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setVaultOpen(true);
                sendVisitBeacon('/transfer', 'tool_use', '使用网页离线加密箱');
              }}
            >
              <IconLock size={15} />
              <span>离线加解密</span>
            </button>
            {onOpenFeedback && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenFeedback}>
                <span>问题反馈</span>
              </button>
            )}
            <span className={`notice-pill ${channelLabel.tone}`} style={{ padding: '7px 14px' }}>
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
              padding: '14px 18px',
              background: channelMode === 'lan_failed' ? 'var(--warning-tint)' : 'var(--danger-tint)',
              borderColor: channelMode === 'lan_failed' ? 'rgba(163,98,16,0.24)' : 'rgba(201,42,42,0.22)',
              color: channelMode === 'lan_failed' ? 'var(--warning)' : 'var(--danger)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12
            }}
          >
            <span style={{ flex: 1, minInlineSize: 220 }}>{errorTip}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {channelMode === 'lan_failed' && (
                <button
                  type="button"
                  className="btn btn-dark btn-sm"
                  onClick={() => {
                    setErrorTip('');
                    void clientRef.current?.allowRelayForCurrentSession();
                  }}
                >
                  仅本次开启跨网加密转发
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErrorTip('')}>
                关闭
              </button>
            </div>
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
          {/* Left Panel: LAN Discovery + Pairing Code + QR + Zero-Traffic Controls */}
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
                    role="img"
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
                  {pairRemainingSec > 0
                    ? `手机扫码或输入上方 6 位码直连 · 剩余 ${Math.floor(pairRemainingSec / 60)}分${String(pairRemainingSec % 60).padStart(2, '0')}秒自动刷新`
                    : '手机端扫码或另一台设备网页输入上方 6 位码即可直连，5 分钟一次性有效'}
                </p>

                {pairCode && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      const invite = `${window.location.origin}/transfer?code=${pairCode}`;
                      void copyTextReliable(invite).then((ok) => {
                        if (ok) {
                          setCopiedInvite(true);
                          window.setTimeout(() => setCopiedInvite(false), 2000);
                        } else {
                          setErrorTip(`浏览器未授予剪贴板权限，请手动复制：${invite}`);
                        }
                      });
                    }}
                  >
                    <IconCopy size={13} />
                    <span>{copiedInvite ? '已复制直连邀请链接' : '复制一键直连邀请链接'}</span>
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, marginBlockStart: 14 }}>
                <input
                  type="text"
                  name="liuxia_pair_code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  className="input mono"
                  placeholder="输入对方 6 位配对码"
                  value={inputCode}
                  onChange={(e) => setInputCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && inputCode.length === 6) {
                      clientRef.current?.requestPairByCode(inputCode);
                    }
                  }}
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
                  暂无其他同网设备。请连接同一 Wi-Fi，或直接使用上方 6 位配对码（IPv4/IPv6 混合网络直接输配对码同样走局域网直连）。
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {peers.map((peer) => {
                    const isTrusted = Boolean(peer.clientKey && trustedPeers.some((tp) => tp.clientKey === peer.clientKey));
                    return (
                      <div key={peer.peerId} className="transfer-row">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          {peer.deviceType === 'desktop' ? <IconDesktop /> : <IconPhone />}
                          <div>
                            <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>{peer.name}</span>
                              {isTrusted && <span className="trusted-chip">常用设备</span>}
                            </div>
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
                          {isTrusted ? '一键重连' : '连接'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {trustedPeers.length > 0 && (
                <div style={{ marginBlockStart: 12, paddingBlockStart: 10, borderBlockStart: '1px solid var(--border-hairline)', display: 'grid', gap: 8 }}>
                  <label className="switch-row" style={{ cursor: 'pointer', padding: '6px 8px' }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 500 }}>常用设备自动同意配对</div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>已记住 {trustedPeers.length} 台同网常用设备</div>
                    </div>
                    <input
                      type="checkbox"
                      {...({ switch: '' } as Record<string, string>)}
                      checked={autoAcceptTrusted}
                      onChange={(e) => {
                        setAutoAcceptTrustedState(e.target.checked);
                        setAutoAcceptTrusted(e.target.checked);
                      }}
                    />
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {trustedPeers.slice(0, 6).map((tp) => (
                      <span key={tp.clientKey} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <span>{tp.name}</span>
                        <button
                          type="button"
                          aria-label={`移除常用设备 ${tp.name}`}
                          style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', padding: 0, lineHeight: 1 }}
                          onClick={() => setTrustedPeers(untrustPeer(tp.clientKey))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section className="panel" aria-labelledby="storage-controls-heading">
              <h2 id="storage-controls-heading" style={{ fontSize: 17, marginBlockEnd: 12 }}>
                直连策略、保存位置与清理开关
              </h2>
              <div style={{ display: 'grid', gap: 10 }}>
                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div>
                    <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconWifi size={14} />
                      <span>严格仅局域网直连</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      默认开启，严禁偷偷消耗服务器流量；跨网时可随时手动切换
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    {...({ switch: '' } as Record<string, string>)}
                    checked={strictLanOnly}
                    onChange={(e) => setStrictLanOnly(e.target.checked)}
                  />
                </label>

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
                      ? channelMode === 'lan_webrtc'
                        ? '局域网端到端直连已就绪，文件不经云服务器满速传输；接收前必弹窗确认保存。'
                        : '已按你的选择开启跨网纯内存加密转发（0 落盘）；接收前必弹窗确认保存。'
                      : '请在左侧点击同局域网设备，或用手机扫码 / 输入对方 6 位配对码建立直连。'}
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

              {connected && channelMode === 'lan_webrtc' && (remoteDeviceType === 'android' || !remoteDeviceType || Boolean(lanTurboUrl)) && (
                <div
                  className="switch-row"
                  style={{
                    marginBlockEnd: 16,
                    background: lanTurboUrl ? 'var(--success-tint)' : 'var(--surface-page)',
                    borderColor: lanTurboUrl ? 'rgba(26, 127, 83, 0.28)' : 'var(--border-hairline)',
                    flexWrap: 'wrap',
                    gap: 10
                  }}
                >
                  <div style={{ minInlineSize: 200, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconWifi size={14} />
                      <span>
                        {lanTurboUrl
                          ? '千兆原生纯内网直连通道已自动就绪（50~100+ MB/s · 0 服务器流量）'
                          : '传几百兆或数 GB 大文件？点击右侧开启千兆原生直连通道'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 2, wordBreak: 'break-all' }}>
                      {lanTurboUrl
                        ? `手机直连地址：${lanTurboUrl}（若浏览器超时，请检查手机代理/VPN 是否绕过局域网及系统「本地网络」权限）`
                        : '浏览器 WebRTC 加密通道通常受单核/路由回环限制在 5~15 MB/s；与安卓手机互传大文件请使用原生千兆内网通道'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {lanTurboUrl ? (
                      <>
                        <a
                          href={lanTurboUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-dark btn-sm"
                        >
                          立即打开满速工作台
                        </a>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            void copyTextReliable(lanTurboUrl).then((ok) => {
                              if (ok) {
                                setCopiedLanTurbo(true);
                                window.setTimeout(() => setCopiedLanTurbo(false), 2000);
                              } else {
                                setErrorTip(`请手动复制千兆直连地址：${lanTurboUrl}`);
                              }
                            });
                          }}
                        >
                          <IconCopy size={13} />
                          <span>{copiedLanTurbo ? '已复制' : '复制地址'}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-dark btn-sm"
                        disabled={lanTurboLoading}
                        onClick={() => {
                          setLanTurboLoading(true);
                          const timeoutId = window.setTimeout(() => {
                            setLanTurboLoading((still) => {
                              if (still) {
                                setErrorTip('等待手机响应千兆通道超时，请确认手机端流匣为最新版并处于前台');
                              }
                              return false;
                            });
                          }, 8000);
                          revokeTimersRef.current.push(timeoutId);
                          void clientRef.current?.requestLanTurbo().catch((err) => {
                            window.clearTimeout(timeoutId);
                            setLanTurboLoading(false);
                            setErrorTip(err instanceof Error ? err.message : '拉起千兆直连通道失败');
                          });
                        }}
                      >
                        {lanTurboLoading ? '正在拉起手机通道...' : '一键开启千兆直连'}
                      </button>
                    )}
                  </div>
                </div>
              )}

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
                  void handleDropDataTransfer(e.dataTransfer);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="visually-hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => void handleFilesSelected(e.target.files)}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                  className="visually-hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => void handleFolderSelected(e.target.files)}
                />
                <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
                  <span className="icon-tile" style={{ background: '#ffffff' }}>
                    <IconTransfer size={22} />
                  </span>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>
                    拖拽文件 / 整个文件夹到此处，或直接按 Ctrl+V 粘贴截图秒传
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>
                    支持照片、视频、文档、安装包与整目录自动打包，同网零服务器流量并自动完整性校验
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBlockStart: 4 }} onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => fileInputRef.current?.click()}>
                      选择多个文件
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => folderInputRef.current?.click()}>
                      <IconFolder size={14} />
                      <span>选择整个文件夹打包发送</span>
                    </button>
                  </div>
                </div>
              </div>

              {(packingStatus || pastedQueue.length > 0) && (
                <div
                  className="switch-row"
                  style={{ marginBlockStart: 12, background: 'var(--surface-console)', flexWrap: 'wrap', gap: 10 }}
                >
                  <div style={{ fontSize: 13, minInlineSize: 180, flex: 1 }}>
                    <strong>{packingStatus || `已暂存 ${pastedQueue.length} 个待发文件`}</strong>
                    {pastedQueue.length > 0 && (
                      <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 2 }}>
                        {pastedQueue.map((f) => `${f.name} (${formatBytes(f.size)})`).join(' · ')}
                      </div>
                    )}
                  </div>
                  {pastedQueue.length > 0 && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!connected}
                        onClick={() => {
                          const toSend = pastedQueue.slice();
                          setPastedQueue([]);
                          setPackingStatus('');
                          void handleFilesSelected(toSend);
                        }}
                      >
                        {connected ? '立即全部发出' : '等待配对后发出'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setPastedQueue([]);
                          setPackingStatus('');
                        }}
                      >
                        清空
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Clipboard / Quick Text (IME-safe Enter per Modern Web Guidance) */}
              <div style={{ display: 'flex', gap: 10, marginBlockStart: 16 }}>
                <input
                  type="text"
                  name="liuxia_clipboard_draft"
                  aria-label="发送链接、验证码或一段文字到对方设备"
                  autoComplete="off"
                  className="input"
                  placeholder="发送链接、验证码或一段文字到对方设备..."
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && connected && draftText.trim()) {
                      void handleSendText();
                    }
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
                    const canCancel = p.status === 'active' || p.status === 'pending';
                    const statusLabel =
                      p.status === 'done'
                        ? p.direction === 'send' && p.verified === false
                          ? '已送达 · 等待对端校验'
                          : '已完成并校验通过'
                        : p.status === 'pending'
                          ? '等待对方确认保存'
                          : p.status === 'cancelled'
                            ? '已取消'
                            : p.status === 'error'
                              ? p.error || '传输失败'
                              : `${pct}% · ${formatBytes(p.transferredBytes)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.bytesPerSec)}/秒`;
                    return (
                      <div key={`${p.transferId}_${p.fileId}`} style={{ display: 'grid', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 14, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 500, wordBreak: 'break-all' }}>
                            {p.direction === 'send' ? '发送 · ' : '接收 · '}
                            {p.fileName}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ color: p.status === 'error' ? 'var(--danger)' : 'var(--ink-tertiary)', fontSize: 13 }}>
                              {statusLabel}
                            </span>
                            {canCancel && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ minBlockSize: 26, padding: '2px 8px', color: 'var(--danger)' }}
                                onClick={() => void clientRef.current?.cancelTransfer(p.transferId)}
                              >
                                取消
                              </button>
                            )}
                            {p.direction === 'send' &&
                              (p.status === 'error' || p.status === 'cancelled') &&
                              connected &&
                              sentFilesCacheRef.current.has(p.transferId) && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ minBlockSize: 26, padding: '2px 10px' }}
                                  onClick={() => {
                                    const cached = sentFilesCacheRef.current.get(p.transferId);
                                    if (cached) void handleFilesSelected(cached);
                                  }}
                                >
                                  重试
                                </button>
                              )}
                          </div>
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

            {/* Received Files with Lightbox Preview, Batch ZIP Download & Local Persistent History */}
            <section className="panel" aria-labelledby="received-heading">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBlockEnd: 12, flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h2 id="received-heading" style={{ fontSize: 17, margin: 0 }}>
                    收发文件记录
                  </h2>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${recordTab === 'session' ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setRecordTab('session')}
                    >
                      本次已收（{receivedList.length}）
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${recordTab === 'history' ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setRecordTab('history')}
                    >
                      本地历史（{historyList.length}）
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {recordTab === 'session' && receivedList.filter((r) => Boolean(r.blobUrl)).length >= 2 && (
                    <button
                      type="button"
                      className="btn btn-dark btn-sm"
                      disabled={batchZipping}
                      onClick={() => void handleDownloadAllReceivedZip()}
                    >
                      <IconDownload size={14} />
                      <span>{batchZipping ? '正在本地打包...' : '一键打包保存全部'}</span>
                    </button>
                  )}
                  {recordTab === 'session' && receivedList.length > 0 && (
                    <button type="button" className="btn btn-danger btn-sm" onClick={handleClearAllRecords}>
                      <IconTrash size={14} />
                      <span>清空本次</span>
                    </button>
                  )}
                  {recordTab === 'history' && historyList.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => {
                        clearTransferHistory();
                        setHistoryList([]);
                      }}
                    >
                      <IconTrash size={14} />
                      <span>清空本地历史</span>
                    </button>
                  )}
                </div>
              </div>

              {recordTab === 'session' ? (
                receivedList.length === 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink-tertiary)' }}>
                    <IconShield size={16} />
                    <span>暂未收到文件。对方发送文件时将先弹窗由你确认保存，支持图片灯箱预览与多文件一键打包下载。</span>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {receivedList.map((rec) => {
                      const isImage = rec.mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(rec.name);
                      const isPdf = rec.mime === 'application/pdf' || /\.pdf$/i.test(rec.name);
                      return (
                        <div key={rec.id} className="transfer-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minInlineSize: 0 }}>
                            {rec.blobUrl && isImage && (
                              <button
                                type="button"
                                className="media-thumb-btn"
                                aria-label={`放大预览 ${rec.name}`}
                                onClick={() => setPreviewRec(rec)}
                              >
                                <img src={rec.blobUrl} alt={rec.name} />
                              </button>
                            )}
                            <div style={{ minInlineSize: 0 }}>
                              <div style={{ fontWeight: 500, wordBreak: 'break-all' }}>{rec.name}</div>
                              <div style={{ fontSize: 12, color: rec.verified ? 'var(--ink-tertiary)' : 'var(--danger)' }}>
                                {formatBytes(rec.size)} · {rec.verified ? '体积与完整性校验通过' : '校验未通过，已拦截残缺文件'} ·{' '}
                                {!rec.verified
                                  ? '未写入磁盘'
                                  : rec.savedToDirectory
                                    ? '已直写指定目录'
                                    : '已触发浏览器保存'}
                              </div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            {rec.blobUrl && (isImage || isPdf) && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setPreviewRec(rec)}
                              >
                                预览
                              </button>
                            )}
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
                      );
                    })}
                  </div>
                )
              ) : historyList.length === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink-tertiary)' }}>
                  <IconShield size={16} />
                  <span>暂无本地传输历史记录（仅保存在当前浏览器本地，服务器不留存任何历史）。</span>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {historyList.slice(0, 30).map((item) => (
                    <div key={item.id} className="transfer-row">
                      <div style={{ minInlineSize: 0 }}>
                        <div style={{ fontWeight: 500, wordBreak: 'break-all', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${item.direction === 'receive' ? 'badge-success' : ''}`}>
                            {item.direction === 'receive' ? '已接收' : '已发送'}
                          </span>
                          <span>{item.name}</span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                          {formatBytes(item.size)} · 对端：{item.peerName} · {new Date(item.timestamp).toLocaleString('zh-CN')}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`删除历史 ${item.name}`}
                        onClick={() => setHistoryList(removeTransferHistory(item.id))}
                      >
                        <IconTrash size={14} />
                      </button>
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
                        onClick={() =>
                          void copyTextReliable(m.text).then((ok) => {
                            if (!ok) setErrorTip('复制失败，请手动选中文字复制');
                          })
                        }
                      >
                        <IconCopy size={14} />
                        <span>复制</span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Security & Usage Safeguards Card */}
            <section className="panel" aria-labelledby="safeguards-heading" style={{ background: 'var(--surface-page)' }}>
              <h2 id="safeguards-heading" style={{ fontSize: 16, marginBlockEnd: 12 }}>
                零流量直连与隐私保护说明
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                <div className="switch-row" style={{ background: '#ffffff', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>默认严格仅走局域网</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                      同一 Wi-Fi 下点对点满速直传，服务器不消耗任何流量；未获允许绝不自动切换中继。
                    </div>
                  </div>
                </div>
                <div className="switch-row" style={{ background: '#ffffff', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>本地水印与离线加密</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginBlockStart: 3 }}>
                      点右上角即可直接给证件照加模板水印或离线加密文件并保存到本机，无需传给别人也能单独使用。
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
        onAcceptLanTurbo={() => void handleAcceptOfferLanTurbo()}
        onReject={() => void handleRejectOffer()}
      />

      <VaultDrawer open={vaultOpen} onClose={() => setVaultOpen(false)} />

      <WatermarkStudioModal
        open={watermarkOpen}
        connected={connected}
        onClose={() => setWatermarkOpen(false)}
        onSendFile={(f) => void handleFilesSelected([f])}
      />

      <ImageCompressModal
        open={compressOpen}
        connected={connected}
        onClose={() => setCompressOpen(false)}
        onSendFile={(f) => void handleFilesSelected([f])}
      />

      <PdfStudioModal
        open={pdfOpen}
        connected={connected}
        onClose={() => setPdfOpen(false)}
        onSendFile={(f) => void handleFilesSelected([f])}
      />

      {/* Native <dialog closedby="any"> Media Lightbox Preview */}
      <dialog
        ref={lightboxRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-label={previewRec ? `预览 ${previewRec.name}` : '媒体预览'}
        className="native-modal-dialog"
        style={{ inlineSize: 'min(920px, calc(100vw - 24px))' }}
      >
        {previewRec && previewRec.blobUrl && (
          <div className="native-modal-shell">
            <header className="native-modal-head">
              <strong style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {previewRec.name}（{formatBytes(previewRec.size)}）
              </strong>
              <div style={{ display: 'inline-flex', gap: 8 }}>
                <a href={previewRec.blobUrl} download={previewRec.name} className="btn btn-primary btn-sm">
                  <IconDownload size={14} />
                  <span>保存到本地</span>
                </a>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label="关闭预览"
                  onClick={() => setPreviewRec(null)}
                >
                  <IconClose size={16} />
                </button>
              </div>
            </header>
            <div className="native-modal-body" style={{ display: 'grid', placeItems: 'center', background: '#141517', minBlockSize: 320 }}>
              {previewRec.mime === 'application/pdf' || /\.pdf$/i.test(previewRec.name) ? (
                <iframe
                  src={previewRec.blobUrl}
                  title={previewRec.name}
                  style={{ inlineSize: '100%', blockSize: '72dvh', border: 'none', borderRadius: 8, background: '#ffffff' }}
                />
              ) : (
                <img
                  src={previewRec.blobUrl}
                  alt={previewRec.name}
                  style={{ maxInlineSize: '100%', maxBlockSize: '72dvh', objectFit: 'contain', borderRadius: 8 }}
                />
              )}
            </div>
          </div>
        )}
      </dialog>
    </main>
  );
}
