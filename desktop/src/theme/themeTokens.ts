export type ThemePresetKey =
  | 'obsidian'
  | 'pine'
  | 'terracotta'
  | 'bronze'
  | 'slate'
  | 'vermilion'
  | 'celadon'
  | 'espresso'
  | 'olive'
  | 'plum'
  | 'custom';

export type ColorMode = 'light' | 'dark' | 'system';

export interface ThemePresetMeta {
  key: Exclude<ThemePresetKey, 'custom'>;
  label: string;
  tagline: string;
  swatch: string;
}

export const LIUXIA_THEME_PRESETS: readonly ThemePresetMeta[] = [
  { key: 'obsidian', label: '曜石极简', tagline: '纯净黑白工业风', swatch: '#111113' },
  { key: 'pine', label: '松烟黛绿', tagline: '沉静松墨护眼', swatch: '#1A5D47' },
  { key: 'terracotta', label: '赤陶暖铜', tagline: '暖调窑变陶土', swatch: '#B34D29' },
  { key: 'bronze', label: '琥珀流金', tagline: '精密仪表暖金', swatch: '#8F6008' },
  { key: 'slate', label: '青岚钛灰', tagline: '冷调阳极钛灰', swatch: '#334155' },
  { key: 'vermilion', label: '朱砂墨韵', tagline: '复古刊物印红', swatch: '#9F2436' },
  { key: 'celadon', label: '天青汝窑', tagline: '宋瓷矿石天青', swatch: '#3B6E75' },
  { key: 'espresso', label: '焙咖胡桃', tagline: '温润胡桃深焙', swatch: '#5C3D2E' },
  { key: 'olive', label: '苔藓橄榄', tagline: '哑光军工苔绿', swatch: '#4A5D23' },
  { key: 'plum', label: '暮梅绛紫', tagline: '东方沉稳绛梅', swatch: '#6B2D5C' },
] as const;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function hexToHsl(hex: string): [number, number, number] {
  const clean = /^#[0-9a-f]{6}$/i.test(hex.trim()) ? hex.trim().slice(1) : '1A5D47';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (n: number) =>
    Math.round(clamp(n + m, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function resolveEffectiveDark(mode: ColorMode, systemPrefersDark: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemPrefersDark;
}

export function resolveThemeCssVars(
  presetKey: ThemePresetKey,
  isDark: boolean,
  customAccentHex: string
): Record<string, string> {
  if (presetKey === 'obsidian') {
    return isDark
      ? {
          '--lx-bg': '#0A0A0C',
          '--lx-rail': 'rgba(20, 20, 23, 0.88)',
          '--lx-surface': '#141417',
          '--lx-surface-tile': '#19191D',
          '--lx-surface-warm': '#1F1F24',
          '--lx-ink': '#FAFAFA',
          '--lx-ink-2': '#A1A1AA',
          '--lx-ink-3': '#71717A',
          '--lx-border': 'rgba(255, 255, 255, 0.11)',
          '--lx-border-strong': 'rgba(255, 255, 255, 0.22)',
          '--lx-primary': '#F4F4F5',
          '--lx-on-primary': '#0A0A0C',
          '--lx-primary-soft': 'rgba(255, 255, 255, 0.12)',
          '--lx-on-primary-soft': '#FAFAFA',
          '--lx-success': '#4ADE80',
          '--lx-success-soft': 'rgba(74, 222, 128, 0.14)',
          '--lx-danger': '#F87171',
          '--lx-danger-soft': 'rgba(248, 113, 113, 0.14)',
          '--lx-warn': '#FBBF24',
          '--lx-warn-soft': 'rgba(251, 191, 36, 0.14)',
        }
      : {
          '--lx-bg': '#F6F6F7',
          '--lx-rail': 'rgba(244, 244, 246, 0.86)',
          '--lx-surface': '#FFFFFF',
          '--lx-surface-tile': '#F8F8F9',
          '--lx-surface-warm': '#EFEFF1',
          '--lx-ink': '#0A0A0C',
          '--lx-ink-2': '#52525B',
          '--lx-ink-3': '#71717A',
          '--lx-border': '#E4E4E7',
          '--lx-border-strong': '#D4D4D8',
          '--lx-primary': '#111113',
          '--lx-on-primary': '#FFFFFF',
          '--lx-primary-soft': '#ECECEE',
          '--lx-on-primary-soft': '#111113',
          '--lx-success': '#15803D',
          '--lx-success-soft': '#ECFDF3',
          '--lx-danger': '#B91C1C',
          '--lx-danger-soft': '#FEF2F2',
          '--lx-warn': '#B45309',
          '--lx-warn-soft': '#FFFBEB',
        };
  }

  const found = LIUXIA_THEME_PRESETS.find((p) => p.key === presetKey);
  const seed = found ? found.swatch : customAccentHex || '#1A5D47';
  const [h, rawS] = hexToHsl(seed);
  const s = clamp(rawS, 0.18, 0.78);

  if (isDark) {
    return {
      '--lx-bg': hslToHex(h, clamp(s * 0.22, 0.04, 0.18), 0.055),
      '--lx-rail': `${hslToHex(h, clamp(s * 0.2, 0.04, 0.16), 0.08)}e0`,
      '--lx-surface': hslToHex(h, clamp(s * 0.2, 0.04, 0.16), 0.092),
      '--lx-surface-tile': hslToHex(h, clamp(s * 0.2, 0.04, 0.16), 0.118),
      '--lx-surface-warm': hslToHex(h, clamp(s * 0.22, 0.05, 0.18), 0.152),
      '--lx-ink': '#FAFAFA',
      '--lx-ink-2': '#A1A1AA',
      '--lx-ink-3': '#71717A',
      '--lx-border': 'rgba(255, 255, 255, 0.11)',
      '--lx-border-strong': 'rgba(255, 255, 255, 0.22)',
      '--lx-primary': hslToHex(h, clamp(s * 0.88, 0.24, 0.72), 0.68),
      '--lx-on-primary': hslToHex(h, clamp(s * 0.6, 0.15, 0.55), 0.11),
      '--lx-primary-soft': hslToHex(h, clamp(s * 0.55, 0.15, 0.48), 0.21),
      '--lx-on-primary-soft': hslToHex(h, clamp(s * 0.78, 0.2, 0.7), 0.86),
      '--lx-success': '#4ADE80',
      '--lx-success-soft': 'rgba(74, 222, 128, 0.14)',
      '--lx-danger': '#F87171',
      '--lx-danger-soft': 'rgba(248, 113, 113, 0.14)',
      '--lx-warn': '#FBBF24',
      '--lx-warn-soft': 'rgba(251, 191, 36, 0.14)',
    };
  }

  return {
    '--lx-bg': hslToHex(h, clamp(s * 0.12, 0.02, 0.09), 0.968),
    '--lx-rail': `${hslToHex(h, clamp(s * 0.14, 0.02, 0.1), 0.955)}dc`,
    '--lx-surface': '#FFFFFF',
    '--lx-surface-tile': hslToHex(h, clamp(s * 0.14, 0.02, 0.1), 0.985),
    '--lx-surface-warm': hslToHex(h, clamp(s * 0.16, 0.03, 0.12), 0.935),
    '--lx-ink': '#0A0A0C',
    '--lx-ink-2': '#52525B',
    '--lx-ink-3': '#71717A',
    '--lx-border': hslToHex(h, clamp(s * 0.16, 0.03, 0.12), 0.885),
    '--lx-border-strong': hslToHex(h, clamp(s * 0.2, 0.04, 0.16), 0.78),
    '--lx-primary': hslToHex(h, s, 0.32),
    '--lx-on-primary': '#FFFFFF',
    '--lx-primary-soft': hslToHex(h, clamp(s * 0.42, 0.1, 0.34), 0.93),
    '--lx-on-primary-soft': hslToHex(h, clamp(s * 0.9, 0.2, 0.8), 0.22),
    '--lx-success': '#15803D',
    '--lx-success-soft': '#ECFDF3',
    '--lx-danger': '#B91C1C',
    '--lx-danger-soft': '#FEF2F2',
    '--lx-warn': '#B45309',
    '--lx-warn-soft': '#FFFBEB',
  };
}

export function applyThemeToDocument(
  presetKey: ThemePresetKey,
  isDark: boolean,
  customAccentHex: string,
  micaEnabled: boolean
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const vars = resolveThemeCssVars(presetKey, isDark, customAccentHex);
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
  root.style.colorScheme = isDark ? 'dark' : 'light';
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.dataset.mica = micaEnabled ? 'on' : 'off';
}
