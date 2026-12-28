import { useEffect, useId, useRef, useState } from 'react';
import { api, formatLocalTime, uploadFormWithProgress, type ReleaseInfo } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { FileDropInput } from '../../components/FileDropInput';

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

export function ReleasesPanel() {
  const [list, setList] = useState<ReleaseInfo[]>([]);
  const [versionName, setVersionName] = useState('1.3.2');
  const [versionCode, setVersionCode] = useState('110');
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
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Edit release rollout/metadata modal state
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

  const load = () => {
    api
      .adminListReleases()
      .then((res) => setList(res.releases || []))
      .catch((e) => setError(e instanceof Error ? e.message : '加载版本列表失败'));
  };

  useEffect(load, []);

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
      setError('请选择要发布的 APK 文件');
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
      setNotice(`已发布 v${created.versionName}（${ABI_LABELS[created.abi] || created.abi} / ${CHANNEL_LABELS[created.channel] || created.channel}），完整性校验值已自动入库`);
      setFile(null);
      load();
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
      setNotice(`已更新 v${editing.versionName}（${editing.abi}）的灰度与发布配置`);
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
      setNotice(`已将 v${rel.versionName}（${rel.abi}）设为「${STATUS_META[next]?.label || next}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    } finally {
      setRowBusyId(null);
    }
  };

  const removeRelease = async (rel: ReleaseInfo) => {
    if (!window.confirm(`确认删除 v${rel.versionName}（${rel.abi}，编码 ${rel.versionCode}）及其服务器 APK 文件吗？`)) {
      return;
    }
    setRowBusyId(rel.id);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteRelease(rel.id);
      setNotice(`已删除 v${rel.versionName}（${rel.abi}）并回收磁盘文件`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除版本失败');
    } finally {
      setRowBusyId(null);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>安卓版本发布与分架构灰度管理</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          上传官方安装包自动生成完整性校验码，支持按架构精准下发、设备哈希百分比灰度与发布后动态放量
        </p>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 18, marginBlockEnd: 16 }}>上传新版本安装包</h2>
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
              <input id="rel-models" className="input" placeholder="例如：小米 15, 红米 K80" value={targetModels} onChange={(e) => setTargetModels(e.target.value)} />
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
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: 'var(--ink-secondary)' }}>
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

        {notice && <div className="notice-banner notice-banner-success" style={{ marginBlockStart: 12 }}>{notice}</div>}
        {error && <div className="notice-banner notice-banner-danger" style={{ marginBlockStart: 12 }}>{error}</div>}
      </section>

      <div tabIndex={0} role="region" aria-label="已发布版本列表" className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>版本</th>
              <th>架构 / 渠道</th>
              <th>体积</th>
              <th>灰度比例</th>
              <th>下载次数</th>
              <th>发布时间</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((rel) => {
              const st = STATUS_META[rel.status] || { label: rel.status, cls: '' };
              const isRowBusy = rowBusyId === rel.id;
              return (
                <tr key={rel.id}>
                  <th>
                    v{rel.versionName}（{rel.versionCode}）
                    {rel.forceUpdate && (
                      <span className="badge badge-danger" style={{ marginInlineStart: 6, fontSize: 11 }}>
                        强制
                      </span>
                    )}
                  </th>
                  <td data-label="架构 / 渠道" style={{ fontSize: 12.5 }}>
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
                  <td data-label="操作">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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
            {list.length === 0 && (
              <tr>
                <td colSpan={8} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                  暂无已上传版本
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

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
                调整版本灰度与说明 · v{editing.versionName}（{ABI_LABELS[editing.abi] || editing.abi}）
              </h2>
              <p className="mono" style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                完整性校验码：{editing.sha256.slice(0, 24)}...
              </p>
            </div>
            <div className="modal-body">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
                  placeholder="例如：Redmi K80, Xiaomi 15"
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
