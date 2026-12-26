import { useEffect, useRef, useState } from 'react';
import { api, uploadFormWithProgress, type ResourcePackInfo } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { FileDropInput } from '../../components/FileDropInput';

export function ResourcesPanel() {
  const [packs, setPacks] = useState<ResourcePackInfo[]>([]);
  const [packKey, setPackKey] = useState('ocr-chi-sim');
  const [name, setName] = useState('中文简体离线识别语言包');
  const [category, setCategory] = useState('ocr');
  const [version, setVersion] = useState('4.1.0');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const [rowBusyKey, setRowBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api
      .adminListResources()
      .then((res) => setPacks(res.resources || []))
      .catch((e) => setError(e instanceof Error ? e.message : '加载资源包失败'));
  };

  useEffect(load, []);

  useEffect(() => {
    return () => {
      abortRef.current?.();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError('请选择资源包文件（如 .traineddata 或预设 JSON）');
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
      setNotice(`已更新资源包「${saved.name}」（SHA-256: ${saved.sha256.slice(0, 12)}...）`);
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
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>按需资源包与转码预设下发</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          将大体积离线文字识别语言包与场景压缩预设移至服务端按需分发，保持安卓安装包常年精简
        </p>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 18, marginBlockEnd: 14 }}>上传或更新资源包</h2>
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="res-key">资源标识</label>
              <input id="res-key" className="input mono" value={packKey} onChange={(e) => setPackKey(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="res-name">中文名称</label>
              <input id="res-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="res-cat">类别</label>
              <select id="res-cat" className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="ocr">离线文字识别语言包</option>
                <option value="media_preset">音视频压缩预设</option>
                <option value="template">文档处理模板</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="res-ver">版本</label>
              <input id="res-ver" className="input" value={version} onChange={(e) => setVersion(e.target.value)} required />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minInlineSize: 240 }}>
              <FileDropInput
                id="res-file"
                label="资源包文件（如 .traineddata 或预设配置）"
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
        {notice && <div className="notice-banner notice-banner-success" style={{ marginBlockStart: 12 }}>{notice}</div>}
        {error && <div className="notice-banner notice-banner-danger" style={{ marginBlockStart: 12 }}>{error}</div>}
      </section>

      <div tabIndex={0} role="region" aria-label="资源包列表" className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>名称</th>
              <th>标识</th>
              <th>版本</th>
              <th>体积</th>
              <th>下载量</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {packs.map((p) => {
              const isRowBusy = rowBusyKey === p.packKey;
              return (
                <tr key={p.packKey}>
                  <th>{p.name}</th>
                  <td data-label="标识" className="mono">{p.packKey}</td>
                  <td data-label="版本">{p.version}</td>
                  <td data-label="体积">{formatBytes(p.fileSize)}</td>
                  <td data-label="下载量">{p.downloadCount}</td>
                  <td data-label="状态">
                    <span className={`badge ${p.enabled ? 'badge-success' : 'badge-warning'}`}>
                      {p.enabled ? '已启用' : '已停用'}
                    </span>
                  </td>
                  <td data-label="操作">
                    <div style={{ display: 'flex', gap: 8 }}>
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
                <td colSpan={7} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                  暂无已上传资源包
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
