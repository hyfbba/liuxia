import { useEffect, useId, useRef, useState } from 'react';
import { api, type CloudConfigRule } from '../../api/client';
import { IconSliders } from '../../components/Icons';
import { useAdminLive } from './AdminLiveContext';

const PRESET_TEMPLATES = [
  {
    label: '关闭高压缩硬编 + 限全高清',
    name: '视频硬编安全降级（全高清）',
    disableHevc: true,
    maxHeight: 1080,
    lowPowerGlass: false
  },
  {
    label: '旧机型标清省流模式',
    name: '旧机型硬解安全降级（标清）',
    disableHevc: true,
    maxHeight: 720,
    lowPowerGlass: false
  },
  {
    label: '低功耗液态玻璃模式',
    name: '低功耗液态玻璃渲染',
    disableHevc: false,
    maxHeight: 0,
    lowPowerGlass: true
  }
];

const QUICK_BRANDS = ['Xiaomi', 'Redmi', 'OPPO', 'vivo', 'HUAWEI', 'HONOR'];

function buildConfigJson(disableHevc: boolean, maxHeight: number, lowPowerGlass: boolean): string {
  const obj: Record<string, unknown> = {};
  if (disableHevc) obj.disableHevcHardware = true;
  if (maxHeight > 0) obj.maxVideoHeight = maxHeight;
  if (lowPowerGlass) obj.lowPowerGlass = true;
  return JSON.stringify(obj);
}

function describeCloudConfigTags(raw: string | Record<string, unknown>): string[] {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return ['自定义参数配置'];
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw;
  }

  const tags: string[] = [];
  if (obj.disableHevcHardware === true) tags.push('关闭高压缩硬件编码');
  if (typeof obj.maxVideoHeight === 'number' && obj.maxVideoHeight > 0) {
    tags.push(`视频最高限 ${obj.maxVideoHeight} 清晰度`);
  }
  if (obj.lowPowerGlass === true) tags.push('启用低功耗液态玻璃');

  for (const [k, v] of Object.entries(obj)) {
    if (k === 'disableHevcHardware' || k === 'maxVideoHeight' || k === 'lowPowerGlass') continue;
    tags.push(`${k}：${String(v)}`);
  }
  return tags.length > 0 ? tags : ['使用客户端默认参数'];
}

function formatPatternLabel(pattern: string, allText: string): string {
  const s = (pattern || '').trim();
  return !s || s === '*' ? allText : s;
}

export function CloudConfigPanel() {
  const [rules, setRules] = useState<CloudConfigRule[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [ruleName, setRuleName] = useState('旧机型硬解安全降级');
  const [brandPattern, setBrandPattern] = useState('*');
  const [modelPattern, setModelPattern] = useState('*');
  const [minSdk, setMinSdk] = useState(26);
  const [maxSdk, setMaxSdk] = useState(31);
  const [priority, setPriority] = useState(100);

  const [disableHevc, setDisableHevc] = useState(true);
  const [maxHeight, setMaxHeight] = useState(720);
  const [lowPowerGlass, setLowPowerGlass] = useState(false);
  const [configJson, setConfigJson] = useState('{"disableHevcHardware":true,"maxVideoHeight":720}');

  const [busy, setBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const formCardRef = useRef<HTMLElement | null>(null);

  // Live device matcher simulator using authentic Android Build.BRAND / Build.MODEL values
  const [simBrand, setSimBrand] = useState('Redmi');
  const [simModel, setSimModel] = useState('23113RKC6C');
  const [simSdk, setSimSdk] = useState(35);
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState<{ matchedRules: string[]; config: Record<string, unknown> } | null>(null);

  const hevcSwitchId = useId();
  const glassSwitchId = useId();

  const live = useAdminLive();
  const load = (silent = false) => {
    api
      .adminListCloudConfigs()
      .then((res) => setRules(res.rules || []))
      .catch((e) => {
        if (!silent) setError(e instanceof Error ? e.message : '加载云控规则失败');
      });
  };

  useEffect(() => {
    load(false);
  }, []);

  useEffect(() => {
    if (live.ticks.cloud === 0) return;
    load(true);
  }, [live.ticks.cloud]);

  const syncVisualToJson = (nextHevc: boolean, nextHeight: number, nextGlass: boolean) => {
    setDisableHevc(nextHevc);
    setMaxHeight(nextHeight);
    setLowPowerGlass(nextGlass);
    setConfigJson(buildConfigJson(nextHevc, nextHeight, nextGlass));
  };

  const handleManualJsonChange = (val: string) => {
    setConfigJson(val);
    try {
      const parsed = JSON.parse(val) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        setDisableHevc(parsed.disableHevcHardware === true);
        setMaxHeight(typeof parsed.maxVideoHeight === 'number' ? parsed.maxVideoHeight : 0);
        setLowPowerGlass(parsed.lowPowerGlass === true);
      }
    } catch {
      // keep raw text while user is typing
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setRuleName('旧机型硬解安全降级');
    setBrandPattern('*');
    setModelPattern('*');
    setMinSdk(26);
    setMaxSdk(31);
    setPriority(100);
    syncVisualToJson(true, 720, false);
  };

  const handleEditStart = (r: CloudConfigRule) => {
    setEditingId(r.id);
    setRuleName(r.ruleName);
    setBrandPattern(r.brandPattern);
    setModelPattern(r.modelPattern);
    setMinSdk(r.minSdk);
    setMaxSdk(r.maxSdk);
    setPriority(r.priority);
    handleManualJsonChange(r.configJson);
    setError('');
    setNotice('');
    formCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (minSdk > maxSdk) {
      setError('最低系统接口版本不能大于最高版本');
      return;
    }
    try {
      const parsed = JSON.parse(configJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('下发参数配置格式必须是有效的键值对对象');
        return;
      }
    } catch {
      setError('高级参数配置格式有误，请检查符号匹配');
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
    if (rowBusyId === r.id) return;
    setRowBusyId(r.id);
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
    } finally {
      setRowBusyId(null);
    }
  };

  const handleDelete = async (r: CloudConfigRule) => {
    if (rowBusyId === r.id) return;
    if (!window.confirm(`确认删除云控规则「${r.ruleName}」吗？`)) return;
    setRowBusyId(r.id);
    setError('');
    setNotice('');
    try {
      await api.adminDeleteCloudConfig(r.id);
      if (editingId === r.id) resetForm();
      setNotice(`已删除规则「${r.ruleName}」`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除规则失败');
    } finally {
      setRowBusyId(null);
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

  const activeCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="admin-stack">
      <header className="admin-page-hero">
        <div className="admin-hero-title-group">
          <span className="admin-hero-icon">
            <IconSliders size={19} />
          </span>
          <div>
            <h1 className="admin-hero-title">机型云控降级策略</h1>
            <p className="admin-hero-sub">
              针对特定硬件编解码或图形兼容异常的机型，无需发版即可通过后台动态下发安全降级参数
            </p>
          </div>
        </div>
        <div className="admin-hero-actions">
          <span className="admin-card-pill admin-card-pill-celadon">
            生效中 {activeCount} / 共 {rules.length} 条规则
          </span>
        </div>
      </header>

      {notice && <div className="notice-banner notice-banner-success">{notice}</div>}
      {error && <div className="notice-banner notice-banner-danger">{error}</div>}

      <section ref={formCardRef} className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">{editingId !== null ? `编辑云控规则 #${editingId}` : '新增云控降级规则'}</h2>
            <p className="admin-card-sub">使用下方中文开关或一键预设快速配置，星号 * 代表匹配全部品牌或机型</p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {PRESET_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRuleName(tpl.name);
                  syncVisualToJson(tpl.disableHevc, tpl.maxHeight, tpl.lowPowerGlass);
                }}
              >
                套用：{tpl.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 12 }}>
            <div className="field">
              <label htmlFor="cc-name">规则名称</label>
              <input id="cc-name" className="input" value={ruleName} onChange={(e) => setRuleName(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="cc-brand">品牌匹配（* 为全部）</label>
              <input id="cc-brand" className="input mono" value={brandPattern} onChange={(e) => setBrandPattern(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-model">机型匹配（* 为全部）</label>
              <input id="cc-model" className="input mono" value={modelPattern} onChange={(e) => setModelPattern(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-min">最低系统接口</label>
              <input id="cc-min" type="number" min={21} max={99} className="input" value={minSdk} onChange={(e) => setMinSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-max">最高系统接口</label>
              <input id="cc-max" type="number" min={21} max={99} className="input" value={maxSdk} onChange={(e) => setMaxSdk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="cc-prio">优先级（越小越优先）</label>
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            <div className="switch-row">
              <label htmlFor={hevcSwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
                <span style={{ fontWeight: 600 }}>关闭高压缩视频硬编</span>
                <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>避免旧芯片转码花屏或闪退</span>
              </label>
              <input
                id={hevcSwitchId}
                type="checkbox"
                {...({ switch: '' } as Record<string, string>)}
                checked={disableHevc}
                onChange={(e) => syncVisualToJson(e.target.checked, maxHeight, lowPowerGlass)}
              />
            </div>

            <div className="switch-row">
              <label htmlFor={glassSwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
                <span style={{ fontWeight: 600 }}>开启低功耗液态玻璃</span>
                <span style={{ fontSize: 12, color: 'var(--adm-ink-3)' }}>降低低端显卡实时折射开销</span>
              </label>
              <input
                id={glassSwitchId}
                type="checkbox"
                {...({ switch: '' } as Record<string, string>)}
                checked={lowPowerGlass}
                onChange={(e) => syncVisualToJson(disableHevc, maxHeight, e.target.checked)}
              />
            </div>

            <div className="field" style={{ justifyContent: 'center' }}>
              <label htmlFor="cc-max-height">视频导出最高清晰度限制</label>
              <select
                id="cc-max-height"
                className="select"
                value={maxHeight}
                onChange={(e) => syncVisualToJson(disableHevc, Number(e.target.value), lowPowerGlass)}
              >
                <option value={0}>不限制分辨率</option>
                <option value={1080}>限制最高 1080 全高清</option>
                <option value={720}>限制最高 720 标清省流</option>
                <option value={480}>限制最高 480 极速兼容</option>
              </select>
            </div>
          </div>

          <details>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--adm-ink-2)', fontWeight: 500 }}>
              展开高级参数配置原文（与上方开关双向联动）
            </summary>
            <div className="field" style={{ marginBlockStart: 8 }}>
              <textarea
                id="cc-json"
                rows={2}
                className="textarea mono"
                value={configJson}
                onChange={(e) => handleManualJsonChange(e.target.value)}
              />
            </div>
          </details>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? '保存中...' : editingId !== null ? '保存规则修改' : '添加并启用规则'}
            </button>
            {editingId !== null && (
              <button type="button" className="btn btn-secondary" onClick={resetForm}>
                取消编辑
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Live Device Matcher Simulator with Real Android Brand Chips */}
      <section className="admin-card">
        <div className="admin-card-head">
          <div>
            <h2 className="admin-card-title">机型云控匹配模拟器</h2>
            <p className="admin-card-sub">使用安卓真实上报的英文品牌/型号与接口版本，即时验证最终合并策略</p>
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {QUICK_BRANDS.map((b) => (
              <button
                key={b}
                type="button"
                className={`btn btn-sm mono ${simBrand === b ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minBlockSize: 26, padding: '0 8px', fontSize: 11.5 }}
                onClick={() => setSimBrand(b)}
              >
                {b}
              </button>
            ))}
          </div>
        </div>
        <form
          onSubmit={handleSimulate}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}
        >
          <div className="field">
            <label htmlFor="sim-brand">测试品牌（设备上报厂商）</label>
            <input id="sim-brand" className="input mono" value={simBrand} onChange={(e) => setSimBrand(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="sim-model">测试机型（设备上报型号）</label>
            <input id="sim-model" className="input mono" value={simModel} onChange={(e) => setSimModel(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="sim-sdk">系统接口版本</label>
            <input id="sim-sdk" type="number" min={21} max={99} className="input" value={simSdk} onChange={(e) => setSimSdk(Number(e.target.value))} />
          </div>
          <button type="submit" className="btn btn-secondary" disabled={simBusy}>
            {simBusy ? '测试中...' : '模拟下发结果'}
          </button>
        </form>
        {simResult && (
          <div className="diagnosis-callout" style={{ gap: 8 }}>
            <div style={{ fontSize: 13 }}>
              <strong>命中规则：</strong>
              {simResult.matchedRules.length > 0 ? simResult.matchedRules.join(' → ') : '未命中任何规则（使用客户端默认配置）'}
            </div>
            <div className="admin-rule-tags">
              {describeCloudConfigTags(simResult.config).map((tag) => (
                <span key={tag} className="admin-rule-tag">{tag}</span>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="admin-card admin-card-flush">
        <div className="admin-card-flush-head">
          <h2 className="admin-card-title">已配置云控规则列表（{rules.length}）</h2>
        </div>
        <div tabIndex={0} role="region" aria-label="云控规则列表" className="table-wrapper" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">优先级</th>
                <th scope="col">规则名称</th>
                <th scope="col">适用品牌与机型</th>
                <th scope="col">系统接口范围</th>
                <th scope="col">下发降级策略</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const isRowBusy = rowBusyId === r.id;
                return (
                  <tr key={r.id}>
                    <td data-label="优先级" className="mono">{r.priority}</td>
                    <th>{r.ruleName}</th>
                    <td data-label="适用品牌与机型">
                      {formatPatternLabel(r.brandPattern, '全部品牌')} / {formatPatternLabel(r.modelPattern, '全部机型')}
                    </td>
                    <td data-label="系统接口范围">
                      接口 {r.minSdk} ~ {r.maxSdk}
                    </td>
                    <td data-label="下发降级策略">
                      <div className="admin-rule-tags">
                        {describeCloudConfigTags(r.configJson).map((tag) => (
                          <span key={tag} className="admin-rule-tag">{tag}</span>
                        ))}
                      </div>
                    </td>
                    <td data-label="状态">
                      <span className={`badge ${r.enabled ? 'badge-success' : 'badge-warning'}`}>
                        {r.enabled ? '生效中' : '已停用'}
                      </span>
                    </td>
                    <td data-label="操作">
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={isRowBusy} onClick={() => handleEditStart(r)}>
                          编辑
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={isRowBusy} onClick={() => void handleToggle(r)}>
                          {r.enabled ? '停用' : '启用'}
                        </button>
                        <button type="button" className="btn btn-danger btn-sm" disabled={isRowBusy} onClick={() => void handleDelete(r)}>
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {rules.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--adm-ink-3)', padding: 26 }}>
                    暂无云控降级规则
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
