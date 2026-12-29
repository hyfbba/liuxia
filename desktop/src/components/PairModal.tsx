import { useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { RefreshCw, X } from 'lucide-react';
import { tauriInvoke, type LocalQrInfo } from '../state/appStore';

interface PairModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (message: string, mode: 'lan_v2' | 'legacy_http') => void;
}

export function PairModal({ open, onClose, onConnected }: PairModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [mode, setMode] = useState<'qr' | 'manual' | 'legacy'>('qr');
  const [qrInfo, setQrInfo] = useState<LocalQrInfo | null>(null);
  const [qrSvg, setQrSvg] = useState<string>('');
  const [manualIp, setManualIp] = useState('');
  const [manualPort, setManualPort] = useState('45881');
  const [manualPin, setManualPin] = useState('');
  const [legacyUrl, setLegacyUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadQr = async (rotatePin: boolean) => {
    try {
      const info = await tauriInvoke<LocalQrInfo>('get_local_qr_info', { rotatePin });
      setQrInfo(info);
      if (info.qrUri) {
        const svg = await QRCode.toString(info.qrUri, {
          type: 'svg',
          width: 176,
          margin: 1,
          color: { dark: '#111113', light: '#FFFFFF' },
        });
        setQrSvg(svg);
      }
    } catch {
      setQrSvg('');
    }
  };

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
      setError('');
      void loadQr(false);
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const handleManualConnect = async () => {
    setBusy(true);
    setError('');
    try {
      const info = await tauriInvoke<{ deviceId: string; trusted: boolean; name: string }>(
        'connect_lan_v2_peer',
        {
          ips: [manualIp.trim()],
          port: Number(manualPort) || 45881,
          expectedFp16: null,
          pin: manualPin.trim() || null,
          qrUri: null,
        }
      );
      if (!info.trusted && !manualPin.trim()) {
        await tauriInvoke('start_sas_pairing', { deviceId: info.deviceId });
      }
      onConnected(`已建立 LAN v2 千兆加密直连（${info.name}）`, 'lan_v2');
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLegacyConnect = async () => {
    setBusy(true);
    setError('');
    try {
      await tauriInvoke('connect_legacy_android', { rawUrl: legacyUrl.trim() });
      onConnected('已连接手机纯内网高速通道（v1.3.x 兼容模式）', 'legacy_http');
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="lx-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="lx-section-head">
          <h1 id={titleId} style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>
            配对码与局域网直连
          </h1>
          <button type="button" className="lx-icon-btn" aria-label="关闭弹窗" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="lx-segmented">
          <button type="button" className={mode === 'qr' ? 'active' : ''} onClick={() => setMode('qr')}>
            手机扫码连本机
          </button>
          <button type="button" className={mode === 'legacy' ? 'active' : ''} onClick={() => setMode('legacy')}>
            连手机旧版地址
          </button>
          <button type="button" className={mode === 'manual' ? 'active' : ''} onClick={() => setMode('manual')}>
            手动 IP 配对
          </button>
        </div>

        {mode === 'qr' && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 192,
                height: 192,
                borderRadius: 12,
                border: '1px solid var(--lx-border)',
                background: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 8,
              }}
              dangerouslySetInnerHTML={{
                __html: qrSvg || '<span style="color:#71717A;font-size:12px">暂无局域网物理网卡</span>',
              }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="lx-badge tabular" style={{ fontSize: 15, padding: '5px 14px' }}>
                配对码：{qrInfo?.pin || '------'}
              </span>
              <button type="button" className="lx-btn sm" onClick={() => void loadQr(true)}>
                <RefreshCw size={13} /> 刷新配对码
              </button>
            </div>
            <p className="lx-section-sub" style={{ textAlign: 'center' }}>
              本机地址：{(qrInfo?.ips ?? []).join(' / ') || '未接入局域网'}:{qrInfo?.tcpPort ?? 45881}
            </p>
          </div>
        )}

        {mode === 'legacy' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="lx-section-sub">
              直接输入安卓流匣 v1.3.x「纯内网双向传」页面显示的局域网地址，绕开浏览器与系统代理直写固态硬盘：
            </p>
            <input
              className="lx-input tabular"
              placeholder="例如 http://192.168.31.232:33183/?pin=839920"
              value={legacyUrl}
              onChange={(e) => setLegacyUrl(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="lx-btn primary"
              disabled={busy || !legacyUrl.trim()}
              onClick={() => void handleLegacyConnect()}
            >
              {busy ? '连接中…' : '立即建立千兆直连'}
            </button>
          </div>
        )}

        {mode === 'manual' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="lx-section-sub">适用于路由器开启广播隔离时，主动出站直连另一台流匣电脑或 LAN v2 设备：</p>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
              <input
                className="lx-input tabular"
                placeholder="对端局域网 IP（如 192.168.31.102）"
                value={manualIp}
                onChange={(e) => setManualIp(e.target.value)}
              />
              <input
                className="lx-input tabular"
                placeholder="端口"
                value={manualPort}
                onChange={(e) => setManualPort(e.target.value)}
              />
            </div>
            <input
              className="lx-input tabular"
              placeholder="6 位配对码（已信任设备可留空）"
              value={manualPin}
              onChange={(e) => setManualPin(e.target.value)}
            />
            <button
              type="button"
              className="lx-btn primary"
              disabled={busy || !manualIp.trim()}
              onClick={() => void handleManualConnect()}
            >
              {busy ? '握手中…' : '发起 mTLS 1.3 加密直连'}
            </button>
          </div>
        )}

        {error && (
          <div
            style={{
              fontSize: 12,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'var(--lx-danger-soft)',
              color: 'var(--lx-danger)',
            }}
          >
            {error}
          </div>
        )}
      </div>
    </dialog>
  );
}
