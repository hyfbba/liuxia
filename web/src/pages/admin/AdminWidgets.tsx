import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconClose, IconSearch } from '../../components/Icons';

export interface AnimatedNumberProps {
  value: number;
  durationMs?: number;
  suffix?: string;
}

export function AnimatedNumber({ value, durationMs = 460, suffix = '' }: AnimatedNumberProps) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(safeTarget);
  const prevRef = useRef(safeTarget);

  useEffect(() => {
    const startVal = prevRef.current;
    prevRef.current = safeTarget;
    if (startVal === safeTarget) {
      setDisplay(safeTarget);
      return;
    }
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof requestAnimationFrame === 'undefined') {
      setDisplay(safeTarget);
      return;
    }

    let rafId = 0;
    const startMs = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - startMs) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = Math.round(startVal + (safeTarget - startVal) * eased);
      setDisplay(cur);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [safeTarget, durationMs]);

  return (
    <span className="tabular">
      {display.toLocaleString('zh-CN')}
      {suffix}
    </span>
  );
}

export function DeltaTag({ current, previous, label = '较昨日' }: { current: number; previous: number; label?: string }) {
  const diff = current - previous;
  if (previous === 0 && current === 0) {
    return <span className="admin-delta admin-delta-flat">{label} 持平</span>;
  }
  if (previous === 0 && current > 0) {
    return <span className="admin-delta admin-delta-up">{label} +{current}</span>;
  }
  const pct = Math.round((diff / Math.max(1, previous)) * 1000) / 10;
  if (diff > 0) {
    return <span className="admin-delta admin-delta-up">{label} ↑ {pct}%</span>;
  }
  if (diff < 0) {
    return <span className="admin-delta admin-delta-down">{label} ↓ {Math.abs(pct)}%</span>;
  }
  return <span className="admin-delta admin-delta-flat">{label} 0%</span>;
}

export function MiniSparkline({
  values,
  color = '#2563eb',
  width = 96,
  height = 30
}: {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  const gradId = useId().replace(/:/g, '');
  const pts = values.length > 0 ? values : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(1, ...pts);
  const padY = 4;
  const usableH = height - padY * 2;
  const stepX = pts.length > 1 ? width / (pts.length - 1) : width;

  const coords = pts.map((v, i) => {
    const x = Math.round(i * stepX * 10) / 10;
    const y = Math.round((height - padY - (v / max) * usableH) * 10) / 10;
    return [x, y] as const;
  });

  const linePath = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const areaPath = `${linePath} L${coords[coords.length - 1][0]},${height} L${coords[0][0]},${height} Z`;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id={`sp_${gradId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#sp_${gradId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface CommandEntry {
  id: string;
  title: string;
  desc: string;
  group: string;
  keywords: string;
  onSelect: () => void;
}

export function AdminCommandPalette({
  open,
  entries,
  onClose
}: {
  open: boolean;
  entries: CommandEntry[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open && typeof el.showModal === 'function') {
      setQuery('');
      setActiveIdx(0);
      el.showModal();
      window.setTimeout(() => inputRef.current?.focus(), 30);
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) =>
      `${e.title} ${e.desc} ${e.group} ${e.keywords}`.toLowerCase().includes(q)
    );
  }, [entries, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const runSelected = (item?: CommandEntry) => {
    if (!item) return;
    onClose();
    item.onSelect();
  };

  return (
    <dialog
      ref={dialogRef}
      className="admin-cmd-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="admin-cmd-head">
        <span id={titleId} className="visually-hidden">全局功能与快捷指令搜索</span>
        <IconSearch size={17} />
        <input
          ref={inputRef}
          type="search"
          className="admin-cmd-input"
          placeholder="输入功能名称、菜单或快捷操作（如：访客、发布、导出、体检）..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && filtered[activeIdx]) {
              e.preventDefault();
              runSelected(filtered[activeIdx]);
            }
          }}
        />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭搜索">
          <IconClose size={15} />
        </button>
      </div>

      <div className="admin-cmd-list" role="listbox" aria-label="搜索结果">
        {filtered.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === activeIdx}
            className="admin-cmd-item"
            data-active={idx === activeIdx ? 'true' : 'false'}
            onMouseEnter={() => setActiveIdx(idx)}
            onClick={() => runSelected(item)}
          >
            <div style={{ display: 'grid', gap: 2, textAlign: 'start' }}>
              <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--ink-primary)' }}>{item.title}</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>{item.desc}</span>
            </div>
            <span className="badge">{item.group}</span>
          </button>
        ))}
        {filtered.length === 0 && (
          <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--ink-tertiary)' }}>
            未找到匹配的功能或操作
          </div>
        )}
      </div>

      <div className="admin-cmd-foot">
        <span>上下方向键选择 · 回车直达 · Esc 关闭</span>
        <span>全部操作实时响应</span>
      </div>
    </dialog>
  );
}

export type SidebarThemeMode = 'navy' | 'dark' | 'light';
export type AccentThemeKey = 'blue' | 'teal' | 'indigo' | 'amber';
export type DensityMode = 'comfortable' | 'compact';

export interface AdminPreferences {
  sidebarTheme: SidebarThemeMode;
  accent: AccentThemeKey;
  density: DensityMode;
  showTabsBar: boolean;
}

export const ACCENT_PRESETS: Record<AccentThemeKey, { label: string; color: string; soft: string }> = {
  blue: { label: '企业蓝', color: '#2563eb', soft: 'rgba(37, 99, 235, 0.10)' },
  teal: { label: '青釉绿', color: '#0d9488', soft: 'rgba(13, 148, 136, 0.10)' },
  indigo: { label: '深靛蓝', color: '#4f46e5', soft: 'rgba(79, 70, 229, 0.10)' },
  amber: { label: '暖琥珀', color: '#d97706', soft: 'rgba(217, 119, 6, 0.11)' }
};

export function AdminAppearanceDrawer({
  open,
  prefs,
  onChange,
  onClose
}: {
  open: boolean;
  prefs: AdminPreferences;
  onChange: (next: AdminPreferences) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const tabsSwitchId = useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="admin-drawer-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="admin-drawer-panel">
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 id={titleId} style={{ fontSize: 17 }}>控制台外观与布局偏好</h2>
            <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
              仅保存在本机浏览器中，即时生效
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭设置抽屉">
            <IconClose size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 20 }}>
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>侧边栏视觉风格</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {(
                [
                  ['navy', '深海蓝', '#141d34'],
                  ['dark', '曜石深灰', '#16181d'],
                  ['light', '纯净浅白', '#ffffff']
                ] as const
              ).map(([id, label, swatch]) => (
                <button
                  key={id}
                  type="button"
                  className="admin-pref-tile"
                  data-selected={prefs.sidebarTheme === id ? 'true' : 'false'}
                  onClick={() => onChange({ ...prefs, sidebarTheme: id })}
                >
                  <span
                    style={{
                      inlineSize: '100%',
                      blockSize: 28,
                      borderRadius: 6,
                      background: swatch,
                      border: '1px solid rgba(15,23,42,0.12)'
                    }}
                  />
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>系统主题强调色</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
              {(Object.entries(ACCENT_PRESETS) as Array<[AccentThemeKey, { label: string; color: string }]>).map(
                ([key, item]) => (
                  <button
                    key={key}
                    type="button"
                    className="admin-pref-tile"
                    style={{ flexDirection: 'row', justifyContent: 'flex-start', padding: '10px 12px' }}
                    data-selected={prefs.accent === key ? 'true' : 'false'}
                    onClick={() => onChange({ ...prefs, accent: key })}
                  >
                    <span
                      style={{
                        inlineSize: 16,
                        blockSize: 16,
                        borderRadius: '50%',
                        background: item.color,
                        flexShrink: 0
                      }}
                    />
                    <span style={{ fontSize: 13, fontWeight: 500 }}>{item.label}</span>
                  </button>
                )
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>界面信息密度</div>
            <div className="admin-segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
              <button
                type="button"
                className="admin-segmented-btn"
                aria-pressed={prefs.density === 'comfortable'}
                onClick={() => onChange({ ...prefs, density: 'comfortable' })}
              >
                标准舒展
              </button>
              <button
                type="button"
                className="admin-segmented-btn"
                aria-pressed={prefs.density === 'compact'}
                onClick={() => onChange({ ...prefs, density: 'compact' })}
              >
                高效紧凑
              </button>
            </div>
          </div>

          <div className="switch-row">
            <label htmlFor={tabsSwitchId} style={{ cursor: 'pointer', display: 'grid', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>显示顶部多标签页栏</span>
              <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                保留已打开的功能页签，便于高频切换
              </span>
            </label>
            <input
              id={tabsSwitchId}
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={prefs.showTabsBar}
              onChange={(e) => onChange({ ...prefs, showTabsBar: e.target.checked })}
            />
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() =>
              onChange({ sidebarTheme: 'navy', accent: 'blue', density: 'comfortable', showTabsBar: true })
            }
          >
            恢复默认
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </dialog>
  );
}
