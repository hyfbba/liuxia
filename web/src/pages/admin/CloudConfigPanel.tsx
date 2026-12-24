import { useEffect, useState } from 'react';
import { api, type CloudConfigRule } from '../../api/client';

export function CloudConfigPanel() {
  const [rules, setRules] = useState<CloudConfigRule[]>([]);
  const [ruleName, setRuleName] = useState('旧机型硬解安全降级');
  const [brandPattern, setBrandPattern] = useState('*');
  const [modelPattern, setModelPattern] = useState('*');
  const [minSdk, setMinSdk] = useState(26);
  const [maxSdk, setMaxSdk] = useState(31);
  const [priority, setPriority] = useState(100);
  const [configJson, setConfigJson] = useState('{"disableHevcHardware":true,"maxVideoHeight":720}');
  const [error, setError] = useState('');

  const load = () => {
    api
      .adminListCloudConfigs()
      .then((res) => setRules(res.rules || []))
      .catch((e) => setError(e instanceof Error ? e.message : '加载云控规则失败'));
  };

  useEffect(load, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.adminCreateCloudConfig({
        ruleName,
        brandPattern,
        modelPattern,
        minSdk,
        maxSdk,
        priority,
        configJson,
        enabled: true
      });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建规则失败');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>机型云控降级策略</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          针对特定硬件编解码兼容异常的机型，无需重新发版即可通过后台动态下发安全参数
        </p>
      </div>

      <section className="panel">
        <h2 style={{ fontSize: 18, marginBlockEnd: 14 }}>新增云控规则</h2>
        <form onSubmit={handleAdd} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="cc-name">规则名称</label>
              <input id="cc-name" className="input" value={ruleName} onChange={(e) => setRuleName(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="cc-brand">品牌通配符</label>
              <input id="cc-brand" className="input mono" value={brandPattern} onChange={(e) => setBrandPattern(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-model">机型通配符</label>
              <input id="cc-model" className="input mono" value={modelPattern} onChange={(e) => setModelPattern(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-min">最低 API</label>
              <input id="cc-min" type="number" className="input" value={minSdk} onChange={(e) => setMinSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-max">最高 API</label>
              <input id="cc-max" type="number" className="input" value={maxSdk} onChange={(e) => setMaxSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-prio">优先级</label>
              <input id="cc-prio" type="number" className="input" value={priority} onChange={(e) => setPriority(Number(e.target.value))} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="cc-json">下发配置内容（JSON）</label>
            <textarea id="cc-json" rows={2} className="textarea mono" value={configJson} onChange={(e) => setConfigJson(e.target.value)} />
          </div>

          <div>
            <button type="submit" className="btn btn-primary">
              添加规则
            </button>
          </div>
          {error && <div className="badge badge-danger" style={{ padding: '6px 12px' }}>{error}</div>}
        </form>
      </section>

      <div tabIndex={0} role="region" aria-label="云控规则列表" className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>规则名称</th>
              <th>品牌 / 机型</th>
              <th>系统范围</th>
              <th>下发参数</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <th>{r.ruleName}</th>
                <td data-label="品牌 / 机型" className="mono">
                  {r.brandPattern} / {r.modelPattern}
                </td>
                <td data-label="系统范围">
                  API {r.minSdk} ~ {r.maxSdk}
                </td>
                <td data-label="下发参数" className="mono" style={{ fontSize: 12 }}>
                  {r.configJson}
                </td>
                <td data-label="操作">
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void api.adminDeleteCloudConfig(r.id).then(load)}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
            {rules.length === 0 && (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                  暂无云控降级规则
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
