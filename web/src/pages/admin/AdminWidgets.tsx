import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconClose, IconSearch } from '../../components/Icons';

export type AdminThemePresetKey = 'obsidian-warm' | 'zinc-mono' | 'pine-ink' | 'charcoal-dark';
export type DensityMode = 'comfortable' | 'compact';

export interface AdminThemeSpec {
  id: AdminThemePresetKey;
  label: string;
  desc: string;
  swatches: [string, string, string];
  series: [string, string, string, string, string];
  border: string;
  muted: string;
  ink: string;
}

export const ADMIN_THEME_PRESETS: Record<AdminThemePresetKey, AdminThemeSpec> = {
  'obsidian-warm': {
    id: 'obsidian-warm',
    label: '暖瓷曜石（推荐）',
    desc: '纯白侧栏 + 曜石黑主控 + 陶土与鼠尾草图表',
    swatches: ['#f6f5f2', '#18181b', '#c25934'],
    series: ['#18181b', '#c25934', '#4a7c6f', '#b08948', '#71717a'],
    border: '#e7e5df',
    muted: '#71717a',
    ink: '#18181b'
  },
  'zinc-mono': {
    id: 'zinc-mono',
    label: '极简冷墨',
    desc: '极浅冷白画布 + 纯黑白灰无色相干扰',
    swatches: ['#fafafa', '#18181b', '#71717a'],
    series: ['#18181b', '#52525b', '#71717a', '#a1a1aa', '#3f3f46'],
    border: '#e4e4e7',
    muted: '#71717a',
    ink: '#09090b'
  },
  'pine-ink': {
    id: 'pine-ink',
    label: '松烟青墨',
    desc: '低饱和松烟墨青主色 + 宣纸柔灰底色',
    swatches: ['#f5f6f4', '#23423a', '#b86b43'],
    series: ['#23423a', '#b86b43', '#5a7d74', '#9c8a68', '#66736e'],
    border: '#e1e5e2',
    muted: '#66736e',
    ink: '#1a2421'
  },
  'charcoal-dark': {
    id: 'charcoal-dark',
    label: '曜石深侧栏',
    desc: '纯石墨黑侧栏 + 清爽白底工作区（零蓝色）',
    swatches: ['#161719', '#f4f5f6', '#c2673a'],
    series: ['#161719', '#c2673a', '#4b7268', '#8c7a5b', '#6b7280'],
    border: '#e5e7eb',
    muted: '#6b7280',
    ink: '#111315'
  }
};

export interface AdminPreferences {
  themePreset: AdminThemePresetKey;
  density: DensityMode;
  showTabsBar: boolean;
}

const AdminThemeContext = createContext<AdminThemeSpec>(ADMIN_THEME_PRESETS['obsidian-warm']);

export function AdminThemeProvider({ preset, children }: { preset: AdminThemePresetKey; children: ReactNode }) {
  const spec = ADMIN_THEME_PRESETS[preset] || ADMIN_THEME_PRESETS['obsidian-warm'];
  return <AdminThemeContext.Provider value={spec}>{children}</AdminThemeContext.Provider>;
}

export function useAdminTheme(): AdminThemeSpec {
  return useContext(AdminThemeContext);
}

/**
 * Safari fallback for <dialog closedby="any"> light-dismiss:
 * Requires BOTH pointerdown and pointerup outside the dialog bounding rect so text selection never dismisses accidentally.
 */
export function useDialogLightDismiss(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        onCloseRef.current();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [dialogRef, open]);
}

export interface AnimatedNumberProps {
  value: number;
  durationMs?: number;
  suffix?: string;
}

export function AnimatedNumber({ value, durationMs = 420, suffix = '' }: AnimatedNumberProps) {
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
  color = '#18181b',
  width = 86,
  height = 28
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
          <stop offset="0%" stopColor={color} stopOpacity="0.18" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#sp_${gradId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AdminSlideDrawer({
  open,
  title,
  subtitle,
  onClose,
  footer,
  children
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  useDialogLightDismiss(dialogRef, open, onClose);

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
      className="admin-detail-drawer"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
    >
      <div className="admin-drawer-panel">
        <div
          className="modal-header"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}
        >
          <div style={{ minInlineSize: 0 }}>
            <h2 id={titleId} style={{ fontSize: 17, margin: 0 }}>{title}</h2>
            {subtitle && (
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--adm-ink-3, #8c8a82)' }}>{subtitle}</p>
            )}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭抽屉">
            <IconClose size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', gap: 16 }}>
          {children}
        </div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </dialog>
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
  useDialogLightDismiss(dialogRef, open, onClose);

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
              <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--adm-ink, #18181b)' }}>{item.title}</span>
              <span style={{ fontSize: 12, color: 'var(--adm-ink-3, #8c8a82)' }}>{item.desc}</span>
            </div>
            <span className="badge">{item.group}</span>
          </button>
        ))}
        {filtered.length === 0 && (
          <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--adm-ink-3, #8c8a82)' }}>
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
  useDialogLightDismiss(dialogRef, open, onClose);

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
    >
      <div className="admin-drawer-panel">
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 id={titleId} style={{ fontSize: 17 }}>控制台外观与配色方案</h2>
            <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--adm-ink-3, #8c8a82)' }}>
              四套克制低饱和配色，仅保存于本机浏览器
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭设置抽屉">
            <IconClose size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 20 }}>
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>高定配色方案</div>
            <div style={{ display: 'grid', gap: 8 }}>
              {(Object.values(ADMIN_THEME_PRESETS) as AdminThemeSpec[]).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="admin-pref-tile"
                  data-selected={prefs.themePreset === item.id ? 'true' : 'false'}
                  onClick={() => onChange({ ...prefs, themePreset: item.id })}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--adm-ink, #18181b)' }}>{item.label}</span>
                    <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                      {item.swatches.map((hex) => (
                        <span
                          key={hex}
                          style={{
                            inlineSize: 14,
                            blockSize: 14,
                            borderRadius: '50%',
                            background: hex,
                            border: '1px solid rgba(24,24,27,0.16)'
                          }}
                        />
                      ))}
                    </span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--adm-ink-3, #8c8a82)' }}>{item.desc}</span>
                </button>
              ))}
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
              <span style={{ fontSize: 12, color: 'var(--adm-ink-3, #8c8a82)' }}>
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

        <div className="modal-footer" style={{ marginTop: 'auto' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() =>
              onChange({
                themePreset: 'obsidian-warm',
                density: 'comfortable',
                showTabsBar: true
              })
            }
          >
            恢复暖瓷曜石默认
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </dialog>
  );
}
