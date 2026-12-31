import { useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api, formatLocalTime, uploadFormWithProgress, type ReleaseInfo } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { copyTextReliable } from '../../protocol/clipboard';
import { FileDropInput } from '../../components/FileDropInput';
import { IconCopy, IconPackage, IconQr, IconSheet } from '../../components/Icons';
import { downloadXlsxWorkbook } from '../../protocol/excelExport';
import { useAdminLive } from './AdminLiveContext';
import { AnimatedNumber, useDialogLightDismiss } from './AdminWidgets';

const STATUS_META: Record<string, { label: string; cls: string }> = {
  published: { label: '已发布', cls: 'badge-success' },
  draft: { label: '草稿', cls: '' },
  disabled: { label: '已停用', cls: 'badge-warning' }
};

const ABI_LABELS: Record<string, string> = {
  'arm64-v8a': '64 位主流架构',
  'armeabi-v7a': '32 位兼容架构',
  universal: '全架构通用'
};

const CHANNEL_LABELS: Record<string, string> = {
  stable: '正式通道',
  beta: '内测通道'
};

function bumpPatchVersion(ver: string): string {
  const parts = ver.split('.').map((p) => Number(p));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return ver || '1.0.0';
}

export function ReleasesPanel() {
  const [list, setList] = useState<ReleaseInfo[]>([]);
  const [versionName, setVersionName] = useState('1.3.3');
  const [versionCode, setVersionCode] = useState('111');
  const [abi, setAbi] = useState('arm64-v8a');
  const [channel, setChannel] = useState('stable');
  const [rolloutPercent, setRolloutPercent] = useState('100');
  const [targetModels, setTargetModels] = useState('');
  const [minOsSdk, setMinOsSdk] = useState('26');
  const [forceUpdate, setForceUpdate] = useState(false);
  const [changelog, setChangelog] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    loaded: number;
    total: number;
    ratio: number;
    bytesPerSec: number;
  } | null>(null);
  const uploadAbortRef = useRef<(() => void) | null>(null);
  const versionSyncedRef = useRef(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [abiFilter, setAbiFilter] = useState<'all' | 'arm64-v8a' | 'armeabi-v7a' | 'universal'>('all');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Edit modal
  const [editing, setEditing] = useState<ReleaseInfo | null>(null);
  const [editRollout, setEditRollout] = useState(100);
  const [editModels, setEditModels] = useState('');
  const [editForce, setEditForce] = useState(false);
  const [editStatus, setEditStatus] = useState('published');
  const [editChangelog, setEditChangelog] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const editDialogRef = useRef<HTMLDialogElement | null>(null);
  const editTitleId = useId();
  useDialogLightDismiss(editDialogRef, Boolean(editing), () => setEditing(null));

  // QR Distribution modal
  const [qrRelease, setQrRelease] = useState<ReleaseInfo | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const qrDialogRef = useRef<HTMLDialogElement | null>(null);
  const qrTitleId = useId();
  useDialogLightDismiss(qrDialogRef, Boolean(qrRelease), () => setQrRelease(null));

  const live = useAdminLive();
  const load = (silent = false) => {
    api
      .adminListReleases()
      .then((res) => {
        const rows = res.releases || [];
        setList(rows);
        if (!versionSyncedRef.current && rows.length > 0) {
          versionSyncedRef.current = true;
          const maxCode = Math.max(...rows.map((r) => r.versionCode || 0));
          const latest = rows.find((r) => r.versionCode === maxCode) || rows[0];
          setVersionCode(String(maxCode + 1));
          setVersionName(bumpPatchVersion(latest.versionName));
        }
      })
      .catch((e) => {
        if (!silent) setError(e instanceof Error ? e.message : '加载版本列表失败');
      });
  };

  useEffect(() => {
    load(false);
  }, []);

  useEffect(() => {
    if (live.ticks.releases === 0) return;
    load(true);
  }, [live.ticks.releases]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.();
    };
  }, []);

  useEffect(() => {
    const el = editDialogRef.current;
    if (!el) return;
    if (editing && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!editing && el.open) {
      el.close();
    }
  }, [editing]);

  useEffect(() => {
    const el = qrDialogRef.current;
    if (!el) return;
    if (qrRelease && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!qrRelease && el.open) {
      el.close();
    }
  }, [qrRelease]);

  const buildDownloadAbsUrl = (rel: ReleaseInfo) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://bbaai.top';
    const path = rel.downloadUrl || `/api/v1/public/releases/${rel.id}/download`;
    return path.startsWith('http') ? path : `${origin}${path}`;
  };

  const openQrModal = async (rel: ReleaseInfo) => {
    setQrRelease(rel);
    setQrDataUrl('');
    try {
      const url = buildDownloadAbsUrl(rel);
      const dataUrl = await QRCode.toDataURL(url, {
        width: 240,
        margin: 2,
        color: { dark: '#18181b', light: '#ffffff' }
      });
      setQrDataUrl(dataUrl);
    } catch {
      setQrDataUrl('');
    }
  };

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyTextReliable(text);
    if (ok) setNotice(`已复制${label}到剪贴板`);
  };

  const stats = useMemo(() => {
    const published = list.filter((r) => r.status === 'published');
    const totalDownloads = list.reduce((sum, r) => sum + (r.downloadCount || 0), 0);
    const totalBytes = list.reduce((sum, r) => sum + (r.fileSize || 0), 0);
    return {
      publishedCount: published.length,
      latestVersion: published[0]?.versionName || list[0]?.versionName || '暂无',
      totalDownloads,
      totalBytes
    };
  }, [list]);

  const filteredList = useMemo(() => {
    if (abiFilter === 'all') return list;
    return list.filter((r) => r.abi === abiFilter);
  }, [list, abiFilter]);

  const openEditModal = (rel: ReleaseInfo) => {
    setEditing(rel);
    setEditRollout(rel.rolloutPercent);
    setEditModels((rel.targetModels || []).join(', '));
    setEditForce(rel.forceUpdate);
    setEditStatus(rel.status);
    setEditChangelog(rel.changelog || '');
    setEditError('');
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError('请先选择要发布的正式安卓安装包');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    setUploadProgress({ loaded: 0, total: file.size, ratio: 0, bytesPerSec: 0 });
    try {
      const fd = new FormData();
      fd.set('versionName', versionName.trim());
      fd.set('versionCode', versionCode);
      fd.set('abi', abi);
      fd.set('channel', channel);
      fd.set('rolloutPercent', rolloutPercent);
      fd.set('targetModels', targetModels);
      fd.set('minOsSdk', minOsSdk);
      fd.set('forceUpdate', String(forceUpdate));
      fd.set('changelog', changelog);
      fd.set('status', 'published');
      fd.set('file', file);

      const { promise, abort } = uploadFormWithProgress<ReleaseInfo>('/api/v1/admin/releases', fd, (prog) => {
        setUploadProgress(prog);
      });
      uploadAbortRef.current = abort;
      const created = await promise;
      setNotice(
        `已发布版本 ${created.versionName}（${ABI_LABELS[created.abi] || created.abi} / ${CHANNEL_LABELS[created.channel] || created.channel}），完整性校验值已自动入库`
      );
      setFile(null);
      setVersionCode(String((created.versionCode || Number(versionCode) || 100) + 1));
      setVersionName(bumpPatchVersion(created.versionName));
      load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
    } finally {
      uploadAbortRef.current = null;
      setUploadProgress(null);
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setEditBusy(true);
    setEditError('');
    try {
      await api.adminUpdateRelease(editing.id, {
        rolloutPercent: Math.max(0, Math.min(100, editRollout)),
        targetModels: editModels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        forceUpdate: editForce,
        status: editStatus,
        changelog: editChangelog
      });
      setNotice(`已更新版本 ${editing.versionName}（${ABI_LABELS[editing.abi] || editing.abi}）的灰度与发布配置`);
      setEditing(null);
      load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : '更新版本信息失败');
    } finally {
      setEditBusy(false);
    }
  };

  const toggleStatus = async (rel: ReleaseInfo) => {
    setRowBusyId(rel.id);
    setError('');
    setNotice('');
    try {
      const next = rel.status === 'published' ? 'disabled' : 'published';
      await api.adminUpdateRelease(rel.id, { status: next });
      setNotice(`已将版本 ${rel.versionName}（${ABI_LABELS[rel.abi] || rel.abi}）设为「${STATUS_META[next]?.label || next}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    } finally {
      setRowBusyId(null);
    }
  };

  const removeRelease = async (rel: ReleaseInfo) => {
    if (!window.confirm(`确认删除版本 ${rel.versionName}（${ABI_LABELS[rel.abi] || rel.abi}，编码 ${rel.versionCode}）及其服务器安装包文件吗？`)) {
      return;
    }
    setRowBusyId(rel.id);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteRelease(rel.id);
      setNotice(`已删除版本 ${rel.versionName}（${ABI_LABELS[rel.abi] || rel.abi}）并回收磁盘空间`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除版本失败');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleExportReleasesExcel = () => {
    const today = new Date().toISOString().slice(0, 10);
    const code = `LX-REL-${today.replace(/-/g, '')}`;
    const meta = `报表编号：${code}   ｜   统计日期：${today}   ｜   制表单位：流匣运营管理平台   ｜   时间口径：北京时间（UTC+8）`;
    downloadXlsxWorkbook(`流匣版本发布台账_${today}.xlsx`, [
      {
        name: '安卓版本台账',
        title: '流匣安卓版本发布与灰度管理台账',
        subtitle: meta,
        showTotals: true,
        orientation: 'landscape',
        columns: [
          { header: '版本名称', width: 14, align: 'center' },
          { header: '版本编码', width: 11, align: 'center', format: 'int' },
          { header: '目标架构', width: 18, align: 'center' },
          { header: '发布渠道', width: 12, align: 'center' },
          { header: '安装包体积', width: 14, align: 'right' },
          { header: '灰度比例', width: 12, format: 'percentInt' },
          { header: '累计下载', width: 14, format: 'int', aggregate: 'sum' },
          { header: '发布状态', width: 12, align: 'center', semanticStatus: true },
          { header: '发布时间', width: 21, align: 'center' },
          { header: '版本更新说明', width: 42, align: 'left' }
        ],
        rows: list.map((rel) => [
          rel.versionName,
          rel.versionCode,
          ABI_LABELS[rel.abi] || rel.abi,
          CHANNEL_LABELS[rel.channel || 'stable'] || rel.channel,
          formatBytes(rel.fileSize),
          rel.rolloutPercent,
          rel.downloadCount,
          STATUS_META[rel.status]?.label || rel.status,
          formatLocalTime(rel.createdAt),
          rel.changelog || '—'
        ])
      }
    ]);
    setNotice('已导出正式版版本发布管理台账（.xlsx）');
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconPackage size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">安卓版本发布与分架构灰度管理</h1>
            <p className="admin-hero-sub">
              自动递增版本编码、一键生成扫码直链二维码与复制校验码，支持按架构精准下发与动态放量
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">当前最新：版本 {stats.latestVersion}</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={list.length === 0}
            onClick={handleExportReleasesExcel}
          >
            <IconSheet size={15} />
            <span>导出版本台账</span>
          </button>
        </div>
      </header>

      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      <div className="admin-kpi-grid admin-kpi-grid-3">
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>在线生效安装包</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={stats.publishedCount} /></div>
          <div className="admin-kpi-sub">仓储共保存 {list.length} 个架构版本</div>
        </article>
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>安装包累计下载</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={stats.totalDownloads} /></div>
          <div className="admin-kpi-sub">官网直链与客户端内自动更新合计</div>
        </article>
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>仓储磁盘占用</span></div>
          <div className="admin-kpi-value">{formatBytes(stats.totalBytes)}</div>
          <div className="admin-kpi-sub">旧版可随时删除以自动回收空间</div>
        </article>
      </div>

      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">上传新版本安装包</h2>
            <p className="admin-card-sub">已自动预填下一推荐版本号与编码，支持按 64 位与 32 位架构分别上传</p>
          </div>
        </div>
        <form onSubmit={handleUpload} style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="rel-vname">版本名称</label>
              <input id="rel-vname" className="input" value={versionName} onChange={(e) => setVersionName(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="rel-vcode">版本编码</label>
              <input id="rel-vcode" type="number" className="input" value={versionCode} onChange={(e) => setVersionCode(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="rel-abi">目标架构</label>
              <select id="rel-abi" className="select" value={abi} onChange={(e) => setAbi(e.target.value)}>
                <option value="arm64-v8a">64 位主流架构（主推精简）</option>
                <option value="armeabi-v7a">32 位旧机型兼容架构</option>
                <option value="universal">全架构通用包</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="rel-channel">发布渠道</label>
              <select id="rel-channel" className="select" value={channel} onChange={(e) => setChannel(e.target.value)}>
                <option value="stable">正式通道</option>
                <option value="beta">内测通道</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="rel-rollout">灰度比例（%）</label>
              <input id="rel-rollout" type="number" min={0} max={100} className="input" value={rolloutPercent} onChange={(e) => setRolloutPercent(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rel-sdk">最低系统接口版本</label>
              <input id="rel-sdk" type="number" min={21} className="input" value={minOsSdk} onChange={(e) => setMinOsSdk(e.target.value)} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="rel-models">白名单机型（逗号分隔，可留空）</label>
              <input id="rel-models" className="input" placeholder="例如：小米 15, 红米旗舰版" value={targetModels} onChange={(e) => setTargetModels(e.target.value)} />
            </div>
            <FileDropInput
              id="rel-file"
              label="正式安装包文件"
              hint="支持点击或拖拽已签名的正式版安卓安装包"
              accept=".apk,application/vnd.android.package-archive"
              file={file}
              onChange={setFile}
            />
          </div>

          <div className="field">
            <label htmlFor="rel-log">版本更新说明</label>
            <textarea id="rel-log" rows={3} className="textarea" placeholder="填写新特性与修复内容，将直接展示在官网与客户端更新弹窗中" value={changelog} onChange={(e) => setChangelog(e.target.value)} />
          </div>

          {uploadProgress && (
            <div style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: 'var(--adm-ink-2)' }}>
                <span>
                  正在上传安装包：{formatBytes(uploadProgress.loaded)} / {formatBytes(uploadProgress.total)}
                </span>
                <span className="tabular">
                  {Math.round(uploadProgress.ratio * 100)}% · {formatBytes(uploadProgress.bytesPerSec)}/秒
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${Math.round(uploadProgress.ratio * 100)}%` }} />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14 }}>
              <input
                type="checkbox"
                {...({ switch: '' } as Record<string, string>)}
                checked={forceUpdate}
                onChange={(e) => setForceUpdate(e.target.checked)}
              />
              <span>设为强制安全更新</span>
            </label>

            <div style={{ display: 'flex', gap: 8 }}>
              {busy && uploadAbortRef.current && (
                <button type="button" className="btn btn-secondary" onClick={() => uploadAbortRef.current?.()}>
                  取消上传
                </button>
              )}
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '正在上传校验...' : '上传并发布版本'}
              </button>
            </div>
          </div>
        </form>
      </section>

      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <h2 className="admin-card-title">已发布版本仓储（{filteredList.length}）</h2>
          <div className="admin-segmented" role="group" aria-label="按架构筛选">
            {(
              [
                ['all', '全部架构'],
                ['arm64-v8a', '64 位主流'],
                ['armeabi-v7a', '32 位兼容'],
                ['universal', '通用包']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="admin-segmented-btn"
                aria-pressed={abiFilter === k}
                onClick={() => setAbiFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div tabIndex={0} role="region" aria-label="已发布版本列表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">版本</th>
                <th scope="col">架构与渠道</th>
                <th scope="col">体积</th>
                <th scope="col">灰度比例</th>
                <th scope="col">下载次数</th>
                <th scope="col">发布时间</th>
                <th scope="col">状态</th>
                <th scope="col">分发与操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredList.map((rel) => {
                const st = STATUS_META[rel.status] || { label: rel.status, cls: '' };
                const isRowBusy = rowBusyId === rel.id;
                return (
                  <tr key={rel.id}>
                    <th>
                      版本 {rel.versionName}（{rel.versionCode}）
                      {rel.forceUpdate && (
                        <span className="badge badge-danger" style={{ marginInlineStart: 6, fontSize: 11 }}>
                          强制
                        </span>
                      )}
                    </th>
                    <td data-label="架构与渠道" style={{ fontSize: 12.5 }}>
                      {ABI_LABELS[rel.abi] || rel.abi} · {CHANNEL_LABELS[rel.channel || 'stable'] || rel.channel}
                    </td>
                    <td data-label="体积">{formatBytes(rel.fileSize)}</td>
                    <td data-label="灰度比例">{rel.rolloutPercent}%</td>
                    <td data-label="下载次数">{rel.downloadCount}</td>
                    <td data-label="发布时间" className="mono" style={{ fontSize: 12 }}>
                      {formatLocalTime(rel.createdAt)}
                    </td>
                    <td data-label="状态">
                      <span className={`badge ${st.cls}`}>{st.label}</span>
                    </td>
                    <td data-label="分发与操作">
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          title="弹出手机扫码下载二维码与校验码"
                          onClick={() => void openQrModal(rel)}
                        >
                          <IconQr size={13} />
                          <span>扫码分发</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={isRowBusy}
                          onClick={() => openEditModal(rel)}
                        >
                          编辑灰度
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={isRowBusy}
                          onClick={() => void toggleStatus(rel)}
                        >
                          {rel.status === 'published' ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={isRowBusy}
                          onClick={() => void removeRelease(rel)}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredList.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 26 }}>
                    暂无符合条件的已上传版本
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* QR Code & Direct Distribution Modal */}
      <dialog
        ref={qrDialogRef}
        aria-labelledby={qrTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (qrDialogRef.current) qrDialogRef.current.returnValue = '';
          setQrRelease(null);
        }}
      >
        {qrRelease && (
          <>
            <div className="modal-header">
              <h2 id={qrTitleId} style={{ fontSize: 18 }}>
                扫码直链分发 · 版本 {qrRelease.versionName}（{ABI_LABELS[qrRelease.abi] || qrRelease.abi}）
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--adm-ink-3)' }}>
                手机浏览器扫描下方二维码即可直接下载当前安装包（体积 {formatBytes(qrRelease.fileSize)}）
              </p>
            </div>
            <div className="modal-body" style={{ alignItems: 'center', textAlign: 'center', gap: 14 }}>
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`版本 ${qrRelease.versionName} 下载二维码`}
                  style={{
                    inlineSize: 210,
                    blockSize: 210,
                    borderRadius: 12,
                    border: '1px solid var(--adm-border)',
                    padding: 8,
                    background: '#ffffff'
                  }}
                />
              ) : (
                <div className="admin-empty-state" style={{ width: '100%' }}>正在生成二维码...</div>
              )}

              <div
                style={{
                  width: '100%',
                  display: 'grid',
                  gap: 8,
                  textAlign: 'start',
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'var(--adm-surface-soft)',
                  border: '1px solid var(--adm-border)'
                }}
              >
                <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>直链下载地址</div>
                <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                  {buildDownloadAbsUrl(qrRelease)}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--adm-ink-3)', marginBlockStart: 4 }}>完整性校验码</div>
                <div className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--adm-ink-2)' }}>
                  {qrRelease.sha256}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleCopy(buildDownloadAbsUrl(qrRelease), '直链下载地址')}
                >
                  <IconCopy size={13} />
                  <span>复制下载直链</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleCopy(qrRelease.sha256, '完整性校验码')}
                >
                  <IconCopy size={13} />
                  <span>复制校验码</span>
                </button>
                {qrRelease.changelog && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleCopy(qrRelease.changelog, '版本更新说明')}
                  >
                    <IconCopy size={13} />
                    <span>复制更新说明</span>
                  </button>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setQrRelease(null)}>
                关闭
              </button>
            </div>
          </>
        )}
      </dialog>

      {/* Edit Release Rollout & Changelog Dialog */}
      <dialog
        ref={editDialogRef}
        aria-labelledby={editTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (editDialogRef.current) editDialogRef.current.returnValue = '';
          setEditing(null);
        }}
      >
        {editing && (
          <form onSubmit={handleSaveEdit} style={{ display: 'contents' }}>
            <div className="modal-header">
              <h2 id={editTitleId} style={{ fontSize: 18 }}>
                调整版本灰度与说明 · 版本 {editing.versionName}（{ABI_LABELS[editing.abi] || editing.abi}）
              </h2>
              <p className="mono" style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--adm-ink-3)' }}>
                完整性校验码：{editing.sha256.slice(0, 24)}...
              </p>
            </div>
            <div className="modal-body">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                <div className="field">
                  <label htmlFor="edit-rollout">灰度放量比例（0~100%）</label>
                  <input
                    id="edit-rollout"
                    type="number"
                    min={0}
                    max={100}
                    className="input"
                    value={editRollout}
                    onChange={(e) => setEditRollout(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="edit-status">发布状态</label>
                  <select
                    id="edit-status"
                    className="select"
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value)}
                  >
                    <option value="published">已发布</option>
                    <option value="draft">草稿</option>
                    <option value="disabled">已停用</option>
                  </select>
                </div>
              </div>

              <div className="field">
                <label htmlFor="edit-models">白名单机型（逗号分隔，命中即不受灰度比例限制）</label>
                <input
                  id="edit-models"
                  className="input"
                  value={editModels}
                  onChange={(e) => setEditModels(e.target.value)}
                  placeholder="例如：小米 15, 红米旗舰版"
                />
              </div>

              <div className="field">
                <label htmlFor="edit-changelog">版本更新说明</label>
                <textarea
                  id="edit-changelog"
                  rows={4}
                  className="textarea"
                  value={editChangelog}
                  onChange={(e) => setEditChangelog(e.target.value)}
                />
              </div>

              <div className="switch-row">
                <label htmlFor="edit-force" style={{ cursor: 'pointer', fontWeight: 500 }}>
                  设为强制安全更新
                </label>
                <input
                  id="edit-force"
                  type="checkbox"
                  {...({ switch: '' } as Record<string, string>)}
                  checked={editForce}
                  onChange={(e) => setEditForce(e.target.checked)}
                />
              </div>

              {editError && <div className="notice-banner notice-banner-danger">{editError}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={editBusy} onClick={() => setEditing(null)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={editBusy}>
                {editBusy ? '保存中...' : '保存调整'}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
