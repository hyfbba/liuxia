import { describe, expect, it } from 'vitest';
import {
  LIUXIA_THEME_PRESETS,
  resolveThemeCssVars,
  resolveEffectiveDark,
  type ThemePresetKey,
} from '../themeTokens';

describe('themeTokens — 10 synced non-AI presets', () => {
  it('matches all 10 curated Android Theme.kt presets verbatim plus custom', () => {
    const expected: Array<[ThemePresetKey, string, string]> = [
      ['obsidian', '曜石极简', '#111113'],
      ['pine', '松烟黛绿', '#1A5D47'],
      ['terracotta', '赤陶暖铜', '#B34D29'],
      ['bronze', '琥珀流金', '#8F6008'],
      ['slate', '青岚钛灰', '#334155'],
      ['vermilion', '朱砂墨韵', '#9F2436'],
      ['celadon', '天青汝窑', '#3B6E75'],
      ['espresso', '焙咖胡桃', '#5C3D2E'],
      ['olive', '苔藓橄榄', '#4A5D23'],
      ['plum', '暮梅绛紫', '#6B2D5C'],
    ];
    expect(LIUXIA_THEME_PRESETS.map((p) => [p.key, p.label, p.swatch.toUpperCase()])).toEqual(
      expected
    );
  });

  it('produces readable light and dark token maps with zero AI-blue defaults', () => {
    for (const preset of LIUXIA_THEME_PRESETS) {
      const light = resolveThemeCssVars(preset.key, false, '#1A5D47');
      const dark = resolveThemeCssVars(preset.key, true, '#1A5D47');
      expect(light['--lx-bg']).not.toBe(dark['--lx-bg']);
      expect(light['--lx-primary'].toLowerCase()).not.toBe('#3b82f6');
      expect(dark['--lx-primary'].toLowerCase()).not.toBe('#6366f1');
      expect(light['--lx-ink']).toBe('#0A0A0C');
      expect(dark['--lx-ink']).toBe('#FAFAFA');
    }
    const customLight = resolveThemeCssVars('custom', false, '#2E6F5E');
    expect(customLight['--lx-primary']).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('resolves colorMode light/dark/system accurately', () => {
    expect(resolveEffectiveDark('light', true)).toBe(false);
    expect(resolveEffectiveDark('dark', false)).toBe(true);
    expect(resolveEffectiveDark('system', true)).toBe(true);
    expect(resolveEffectiveDark('system', false)).toBe(false);
  });
});
