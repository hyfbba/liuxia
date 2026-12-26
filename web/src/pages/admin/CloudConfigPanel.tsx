import { useEffect, useState } from 'react';
import { api, type CloudConfigRule } from '../../api/client';

const PRESET_TEMPLATES = [
  {
    label: '禁用 HEVC 硬编 + 限 1080p',
    name: '视频硬编安全降级（1080p）',
    json: '{"disableHevcHardware":true,"maxVideoHeight":1080}'
  },
  {
    label: '旧机型 720p 省流模式',
    name: '旧机型硬解安全降级（720p）',
    json: '{"disableHevcHardware":true,"maxVideoHeight":720}'
  },
  {
    label: '低功耗液态玻璃模式',
    name: '低功耗液态玻璃渲染',
    json: '{"lowPowerGlass":true}'
  }
];

export function CloudConfigPanel() {
  const [rules, setRules] = useState<CloudConfigRule[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [ruleName, setRuleName] = useState('旧机型硬解安全降级');
  const [brandPattern, setBrandPattern] = useState('*');
  const [modelPattern, setModelPattern] = useState('*');
  const [minSdk, setMinSdk] = useState(26);
  const [maxSdk, setMaxSdk] = useState(31);
  const [priority, setPriority] = useState(100);
  const [configJson, setConfigJson] = useState('{"disableHevcHardware":true,"maxVideoHeight":720}');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Live device matcher simulator
  const [simBrand, setSimBrand] = useState('Redmi');
  const [simModel, setSimModel] = useState('M332BF');
  const [simSdk, setSimSdk] = useState(35);
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState<{ matchedRules: string[]; config: Record<string, unknown> } | null>(null);

  const load = () => {
    api
      .adminListCloudConfigs()
      .then((res) => setRules(res.rules || []))
      .catch((e) => setError(e instanceof Error ? e.message : '加载云控规则失败'));
  };

  useEffect(load, []);

  const resetForm = () => {
    setEditingId(null);
    setRuleName('旧机型硬解安全降级');
    setBrandPattern('*');
    setModelPattern('*');
    setMinSdk(26);
    setMaxSdk(31);
    setPriority(100);
    setConfigJson('{"disableHevcHardware":true,"maxVideoHeight":720}');
  };

  const handleEditStart = (r: CloudConfigRule) => {
    setEditingId(r.id);
    setRuleName(r.ruleName);
    setBrandPattern(r.brandPattern);
    setModelPattern(r.modelPattern);
    setMinSdk(r.minSdk);
    setMaxSdk(r.maxSdk);
    setPriority(r.priority);
    setConfigJson(r.configJson);
    setError('');
    setNotice('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (minSdk > maxSdk) {
      setError('最低 API 不能大于最高 API');
      return;
    }
    try {
      const parsed = JSON.parse(configJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('下发配置内容必须是合法的 JSON 对象（例如 {"lowPowerGlass":true}）');
        return;
      }
    } catch {
      setError('下发配置内容 JSON 语法无效，请检查引号和括号');
      return;
    }

    setBusy(true);
    try {
      const payload = {
        ruleName: ruleName.trim(),
        brandPattern: brandPattern.trim() || '*',
        modelPattern: modelPattern.trim() || '*',
        minSdk,
        maxSdk,
        priority: Math.max(1, Number(priority) || 1),
        configJson: configJson.trim(),
        enabled: true
      };
      if (editingId !== null) {
        const existing = rules.find((r) => r.id === editingId);
        await api.adminUpdateCloudConfig(editingId, { ...payload, enabled: existing?.enabled ?? true });
        setNotice(`已更新云控规则「${payload.ruleName}」`);
        resetForm();
      } else {
        await api.adminCreateCloudConfig(payload);
        setNotice(`已添加云控规则「${payload.ruleName}」`);
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存规则失败');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (r: CloudConfigRule) => {
    setError('');
    setNotice('');
    try {
      await api.adminUpdateCloudConfig(r.id, {
        ruleName: r.ruleName,
        brandPattern: r.brandPattern,
        modelPattern: r.modelPattern,
        minSdk: r.minSdk,
        maxSdk: r.maxSdk,
        priority: r.priority,
        configJson: r.configJson,
        enabled: !r.enabled
      });
      setNotice(`已${!r.enabled ? '启用' : '停用'}规则「${r.ruleName}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleDelete = async (r: CloudConfigRule) => {
    if (!window.confirm(`确认删除云控规则「${r.ruleName}」吗？`)) return;
    setError('');
    setNotice('');
    try {
      await api.adminDeleteCloudConfig(r.id);
      if (editingId === r.id) resetForm();
      setNotice(`已删除规则「${r.ruleName}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除规则失败');
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSimBusy(true);
    setError('');
    try {
      const res = await api.testCloudConfig(simBrand.trim(), simModel.trim(), simSdk);
      setSimResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '模拟匹配失败');
    } finally {
      setSimBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>机型云控降级策略</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          针对特定硬件编解码或图形兼容异常的机型，无需重新发版即可通过后台动态下发安全参数，支持实时模拟验证
        </p>
      </div>

      <section className="panel" style={{ display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ fontSize: 18 }}>{editingId !== null ? `编辑云控规则 #${editingId}` : '新增云控规则'}</h2>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {PRESET_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRuleName(tpl.name);
                  setConfigJson(tpl.json);
                }}
              >
                套用：{tpl.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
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
              <input id="cc-min" type="number" min={21} max={99} className="input" value={minSdk} onChange={(e) => setMinSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-max">最高 API</label>
              <input id="cc-max" type="number" min={21} max={99} className="input" value={maxSdk} onChange={(e) => setMaxSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-prio">优先级（越小越优先，≥ 1）</label>
              <input
                id="cc-prio"
                type="number"
                min={1}
                className="input"
                value={priority}
                onChange={(e) => setPriority(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="cc-json">下发配置内容（JSON）</label>
            <textarea id="cc-json" rows={2} className="textarea mono" value={configJson} onChange={(e) => setConfigJson(e.target.value)} />
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? '保存中...' : editingId !== null ? '保存修改' : '添加规则'}
            </button>
            {editingId !== null && (
              <button type="button" className="btn btn-secondary" onClick={resetForm}>
                取消编辑
              </button>
            )}
          </div>
          {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
          {error && <div className="notice-banner notice-banner-danger">{error}</div>}
        </form>
      </section>

      {/* Live Device Matcher Simulator */}
      <section className="panel" style={{ display: 'grid', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 16 }}>机型云控匹配模拟器</h2>
          <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
            输入任意安卓品牌、机型与系统 API，实时验证最终下发给该手机的合并配置 JSON
          </p>
        </div>
        <form
          onSubmit={handleSimulate}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}
        >
          <div className="field">
            <label htmlFor="sim-brand">测试品牌</label>
            <input id="sim-brand" className="input" value={simBrand} onChange={(e) => setSimBrand(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="sim-model">测试机型</label>
            <input id="sim-model" className="input" value={simModel} onChange={(e) => setSimModel(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="sim-sdk">系统 API</label>
            <input id="sim-sdk" type="number" min={21} max={99} className="input" value={simSdk} onChange={(e) => setSimSdk(Number(e.target.value))} />
          </div>
          <button type="submit" className="btn btn-secondary" disabled={simBusy}>
            {simBusy ? '测试中...' : '模拟下发结果'}
          </button>
        </form>
        {simResult && (
          <div className="diagnosis-callout" style={{ gap: 6 }}>
            <div style={{ fontSize: 13 }}>
              <strong>命中规则：</strong>
              {simResult.matchedRules.length > 0 ? simResult.matchedRules.join(' → ') : '未命中任何规则（使用客户端默认配置）'}
            </div>
            <pre className="mono" style={{ margin: 0, fontSize: 12, overflowX: 'auto' }}>
              {JSON.stringify(simResult.config, null, 2)}
            </pre>
          </div>
        )}
      </section>

      <div tabIndex={0} role="region" aria-label="云控规则列表" className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>优先级</th>
              <th>规则名称</th>
              <th>品牌 / 机型</th>
              <th>系统范围</th>
              <th>下发参数</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td data-label="优先级" className="mono">{r.priority}</td>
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
                <td data-label="状态">
                  <span className={`badge ${r.enabled ? 'badge-success' : 'badge-warning'}`}>
                    {r.enabled ? '生效中' : '已停用'}
                  </span>
                </td>
                <td data-label="操作">
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleEditStart(r)}>
                      编辑
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleToggle(r)}>
                      {r.enabled ? '停用' : '启用'}
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleDelete(r)}>
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {rules.length === 0 && (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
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
