import { useEffect, useState } from 'react';
import { api, type ReleaseInfo } from '../../api/client';
import { formatBytes } from '../../protocol/filename';
import { FileDropInput } from '../../components/FileDropInput';

export function ReleasesPanel() {
  const [list, setList] = useState<ReleaseInfo[]>([]);
  const [versionName, setVersionName] = useState('1.0.0');
  const [versionCode, setVersionCode] = useState('100');
  const [abi, setAbi] = useState('arm64-v8a');
  const [rolloutPercent, setRolloutPercent] = useState('100');
  const [targetModels, setTargetModels] = useState('');
  const [minOsSdk, setMinOsSdk] = useState('26');
  const [forceUpdate, setForceUpdate] = useState(false);
  const [changelog, setChangelog] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api
      .adminListReleases()
      .then((res) => setList(res.releases || []))
      .catch((e) => setError(e instanceof Error ? e.message : '加载版本列表失败'));
  };

  useEffect(load, []);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError('请选择要发布的 APK 文件');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const fd = new FormData();
      fd.set('versionName', versionName);
      fd.set('versionCode', versionCode);
      fd.set('abi', abi);
      fd.set('channel', 'stable');
      fd.set('rolloutPercent', rolloutPercent);
      fd.set('targetModels', targetModels);
      fd.set('minOsSdk', minOsSdk);
      fd.set('forceUpdate', String(forceUpdate));
      fd.set('changelog', changelog);
      fd.set('status', 'published');
      fd.set('file', file);

      const created = await api.adminCreateRelease(fd);
      setNotice(`已发布 v${created.versionName}（${created.abi}），SHA-256 已自动计算入库`);
      setFile(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (rel: ReleaseInfo) => {
    const next = rel.status === 'published' ? 'disabled' : 'published';
    await api.adminUpdateRelease(rel.id, { status: next });
    load();
  };

  const removeRelease = async (id: number) => {
    await api.adminDeleteRelease(id);
    load();
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>安卓版本发布与按 ABI 灰度管理</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          上传官方 APK 自动生成 SHA-256，支持按架构精准下发、设备哈希百分比灰度与机型白名单
        </p>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 18, marginBlockEnd: 16 }}>上传新版本 APK</h2>
        <form onSubmit={handleUpload} style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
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
                <option value="arm64-v8a">arm64-v8a（主推精简）</option>
                <option value="armeabi-v7a">armeabi-v7a（旧 32 位）</option>
                <option value="universal">universal（全架构兼容）</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="rel-rollout">灰度比例（%）</label>
              <input id="rel-rollout" type="number" min={0} max={100} className="input" value={rolloutPercent} onChange={(e) => setRolloutPercent(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rel-sdk">最低安卓 API</label>
              <input id="rel-sdk" type="number" min={21} className="input" value={minOsSdk} onChange={(e) => setMinOsSdk(e.target.value)} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="rel-models">白名单机型（逗号分隔，可留空）</label>
              <input id="rel-models" className="input" placeholder="例如：Xiaomi 15, Pixel 9 Pro" value={targetModels} onChange={(e) => setTargetModels(e.target.value)} />
            </div>
            <FileDropInput
              id="rel-file"
              label="正式安装包（APK）"
              hint="支持点击或拖拽已签名的正式版 .apk 文件"
              accept=".apk,application/vnd.android.package-archive"
              file={file}
              onChange={setFile}
            />
          </div>

          <div className="field">
            <label htmlFor="rel-log">版本更新说明</label>
            <textarea id="rel-log" rows={3} className="textarea" placeholder="填写新特性与修复内容，将直接展示在官网与 App 更新弹窗中" value={changelog} onChange={(e) => setChangelog(e.target.value)} />
          </div>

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

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? '正在上传校验...' : '上传并发布版本'}
            </button>
          </div>
        </form>

        {notice && <div className="badge badge-success" style={{ marginBlockStart: 12, padding: '6px 12px' }}>{notice}</div>}
        {error && <div className="badge badge-danger" style={{ marginBlockStart: 12, padding: '6px 12px' }}>{error}</div>}
      </section>

      <div tabIndex={0} role="region" aria-label="已发布版本列表" className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>版本</th>
              <th>架构</th>
              <th>体积</th>
              <th>灰度比例</th>
              <th>下载次数</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((rel) => (
              <tr key={rel.id}>
                <th>
                  v{rel.versionName}（{rel.versionCode}）
                </th>
                <td data-label="架构">{rel.abi}</td>
                <td data-label="体积">{formatBytes(rel.fileSize)}</td>
                <td data-label="灰度比例">{rel.rolloutPercent}%</td>
                <td data-label="下载次数">{rel.downloadCount}</td>
                <td data-label="状态">
                  <span className={`badge ${rel.status === 'published' ? 'badge-success' : 'badge-warning'}`}>
                    {rel.status === 'published' ? '已发布' : '已停用'}
                  </span>
                </td>
                <td data-label="操作">
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void toggleStatus(rel)}>
                      {rel.status === 'published' ? '停用' : '启用'}
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeRelease(rel.id)}>
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                  暂无已上传版本
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
