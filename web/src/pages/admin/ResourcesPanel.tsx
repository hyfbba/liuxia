import { useEffect, useMemo, useRef, useState } from 'react';
import { api, uploadFormWithProgress, type ResourcePackInfo } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { FileDropInput } from '../../components/FileDropInput';
import { IconLayers } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';
import { AnimatedNumber } from './AdminWidgets';

const CATEGORY_LABELS: Record<string, string> = {
  ocr: '离线文字识别',
  media_preset: '音视频压缩预设',
  template: '文档处理模板'
};

export function ResourcesPanel() {
  const live = useAdminLive();
  const [packs, setPacks] = useState<ResourcePackInfo[]>([]);
  const [packKey, setPackKey] = useState('ocr-chi-sim');
  const [name, setName] = useState('中文简体离线识别语言包');
  const [category, setCategory] = useState('ocr');
  const [version, setVersion] = useState('4.1.0');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const formCardRef = useRef<HTMLElement | null>(null);
  const [rowBusyKey, setRowBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = (silent = false) => {
    api
      .adminListResources()
      .then((res) => setPacks(res.resources || []))
      .catch((e) => {
        if (!silent) setError(e instanceof Error ? e.message : '加载资源包失败');
      });
  };

  useEffect(() => {
    load(false);
  }, []);

  useEffect(() => {
    if (live.ticks.resources === 0) return;
    load(true);
  }, [live.ticks.resources]);

  useEffect(() => {
    return () => {
      abortRef.current?.();
    };
  }, []);

  const stats = useMemo(() => {
    const enabledCount = packs.filter((p) => p.enabled).length;
    const totalDownloads = packs.reduce((s, p) => s + (p.downloadCount || 0), 0);
    const totalBytes = packs.reduce((s, p) => s + (p.fileSize || 0), 0);
    return { enabledCount, totalDownloads, totalBytes };
  }, [packs]);

  const handleLoadForUpdate = (p: ResourcePackInfo) => {
    setPackKey(p.packKey);
    setName(p.name);
    setCategory(p.category);
    setVersion(p.version);
    setFile(null);
    setNotice(`已载入资源包「${p.name}」参数，选择新文件上传即可覆盖升级`);
    formCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError('请选择资源包文件（如离线识别词库包或预设配置文件）');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    setUploadPct(0);
    try {
      const fd = new FormData();
      fd.set('packKey', packKey.trim());
      fd.set('name', name.trim());
      fd.set('category', category);
      fd.set('version', version.trim());
      fd.set('enabled', 'true');
      fd.set('file', file);
      const { promise, abort } = uploadFormWithProgress<ResourcePackInfo>('/api/v1/admin/resources', fd, (p) => {
        setUploadPct(Math.round(p.ratio * 100));
      });
      abortRef.current = abort;
      const saved = await promise;
      setNotice(`已更新资源包「${saved.name}」（校验值：${saved.sha256.slice(0, 12)}...）`);
      setFile(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传资源包失败');
    } finally {
      abortRef.current = null;
      setUploadPct(null);
      setBusy(false);
    }
  };

  const handleToggle = async (p: ResourcePackInfo) => {
    setRowBusyKey(p.packKey);
    setError('');
    setNotice('');
    try {
      await api.adminToggleResource(p.packKey, !p.enabled);
      setNotice(`已${!p.enabled ? '启用' : '停用'}资源包「${p.name}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    } finally {
      setRowBusyKey(null);
    }
  };

  const handleDelete = async (p: ResourcePackInfo) => {
    if (!window.confirm(`确认删除资源包「${p.name}」（${p.packKey}）及其服务器文件吗？`)) return;
    setRowBusyKey(p.packKey);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteResource(p.packKey);
      setNotice(`已删除资源包「${p.name}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除资源包失败');
    } finally {
      setRowBusyKey(null);
    }
  };

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconLayers size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">按需资源包与转码预设下发</h1>
            <p className="admin-hero-sub">
              将大体积离线文字识别语言包与场景压缩预设移至服务端按需分发，保持安卓主包常年精简
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill">已托管 {packs.length} 项资源包</span>
        </div>
      </header>

      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      <div className="admin-kpi-grid admin-kpi-grid-3">
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>启用中资源包</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={stats.enabledCount} /></div>
          <div className="admin-kpi-sub">共托管 {packs.length} 项按需扩展</div>
        </article>
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>累计客户端拉取</span></div>
          <div className="admin-kpi-value"><AnimatedNumber value={stats.totalDownloads} /></div>
          <div className="admin-kpi-sub">仅在首次触发功能时按需下载</div>
        </article>
        <article className="admin-kpi-card admin-kpi-card-plain">
          <div className="admin-kpi-head"><span>资源仓磁盘占用</span></div>
          <div className="admin-kpi-value">{formatBytes(stats.totalBytes)}</div>
          <div className="admin-kpi-sub">支持随时覆盖升级与空间回收</div>
        </article>
      </div>

      <section ref={formCardRef} className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">上传或更新按需资源包</h2>
            <p className="admin-card-sub">客户端在首次使用对应高级功能时按需拉取并校验完整性</p>
          </div>
        </div>
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="res-key">资源标识编码</label>
              <input id="res-key" className="input mono" value={packKey} onChange={(e) => setPackKey(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="res-name">中文名称</label>
              <input id="res-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="res-cat">资源类别</label>
              <select id="res-cat" className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="ocr">离线文字识别语言包</option>
                <option value="media_preset">音视频压缩预设</option>
                <option value="template">文档处理模板</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="res-ver">资源版本号</label>
              <input id="res-ver" className="input" value={version} onChange={(e) => setVersion(e.target.value)} required />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minInlineSize: 240 }}>
              <FileDropInput
                id="res-file"
                label="资源包文件（词库包或预设配置文件）"
                hint="上传后自动计算完整校验值并向客户端按需分发"
                file={file}
                onChange={setFile}
              />
            </div>
            {busy && abortRef.current && (
              <button type="button" className="btn btn-secondary" onClick={() => abortRef.current?.()}>
                取消上传
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? `上传中 ${uploadPct ?? 0}%...` : '上传资源包'}
            </button>
          </div>
          {uploadPct !== null && (
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${uploadPct}%` }} />
            </div>
          )}
        </form>
      </section>

      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <h2 className="admin-card-title">已托管资源包列表（{packs.length}）</h2>
        </div>
        <div tabIndex={0} role="region" aria-label="资源包列表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">名称</th>
                <th scope="col">类别</th>
                <th scope="col">版本</th>
                <th scope="col">体积</th>
                <th scope="col">下载量</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {packs.map((p) => {
                const isRowBusy = rowBusyKey === p.packKey;
                return (
                  <tr key={p.packKey}>
                    <th>
                      <div>{p.name}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: 'var(--adm-ink-3)' }}>{p.packKey}</div>
                    </th>
                    <td data-label="类别">
                      <span className="badge">{CATEGORY_LABELS[p.category] || p.category}</span>
                    </td>
                    <td data-label="版本">版本 {p.version}</td>
                    <td data-label="体积">{formatBytes(p.fileSize)}</td>
                    <td data-label="下载量">{p.downloadCount}</td>
                    <td data-label="状态">
                      <span className={`badge ${p.enabled ? 'badge-success' : 'badge-warning'}`}>
                        {p.enabled ? '已启用' : '已停用'}
                      </span>
                    </td>
                    <td data-label="操作">
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={isRowBusy}
                          onClick={() => handleLoadForUpdate(p)}
                        >
                          载入更新
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={isRowBusy}
                          onClick={() => void handleToggle(p)}
                        >
                          {p.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={isRowBusy}
                          onClick={() => void handleDelete(p)}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {packs.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 26 }}>
                    暂无已上传资源包
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
