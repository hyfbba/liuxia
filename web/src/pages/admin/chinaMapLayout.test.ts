import { describe, expect, it } from 'vitest';
import {
  CHINA_PROVINCE_COORDS,
  CHINA_PROVINCE_CALLOUTS,
  ALL_34_CHINA_PROVINCES,
  buildChinaMapChartOption
} from '../../components/chinaMapConfig';

describe('China 34-province cartographic layout', () => {
  it('defines visual center coordinates for all 34 provincial divisions including Taiwan, HK, Macau', () => {
    expect(ALL_34_CHINA_PROVINCES).toHaveLength(34);
    for (const name of ALL_34_CHINA_PROVINCES) {
      expect(CHINA_PROVINCE_COORDS[name], `missing coord for ${name}`).toBeDefined();
      const [lng, lat] = CHINA_PROVINCE_COORDS[name];
      expect(lng).toBeGreaterThan(73);
      expect(lng).toBeLessThan(136);
      expect(lat).toBeGreaterThan(17);
      expect(lat).toBeLessThan(54);
    }
    expect(ALL_34_CHINA_PROVINCES).toContain('台湾');
    expect(ALL_34_CHINA_PROVINCES).toContain('香港');
    expect(ALL_34_CHINA_PROVINCES).toContain('澳门');
    expect(ALL_34_CHINA_PROVINCES).toContain('青海');
    expect(ALL_34_CHINA_PROVINCES).toContain('四川');
    expect(ALL_34_CHINA_PROVINCES).toContain('山西');
    expect(ALL_34_CHINA_PROVINCES).toContain('天津');
    expect(ALL_34_CHINA_PROVINCES).toContain('江苏');
    expect(ALL_34_CHINA_PROVINCES).toContain('浙江');
  });

  it('keeps every displayed label anchor well-separated with zero collisions across all 34 provinces', () => {
    const resolvedPos = ALL_34_CHINA_PROVINCES.map((name) => {
      const callout = CHINA_PROVINCE_CALLOUTS[name];
      const pt = callout ? callout.labelCoord : CHINA_PROVINCE_COORDS[name];
      return { name, lng: pt[0], lat: pt[1] };
    });

    for (let i = 0; i < resolvedPos.length; i++) {
      for (let j = i + 1; j < resolvedPos.length; j++) {
        const a = resolvedPos[i];
        const b = resolvedPos[j];
        // Approximate equirectangular visual distance in degrees (aspectScale 0.78)
        const dx = (a.lng - b.lng) * 0.78;
        const dy = a.lat - b.lat;
        const dist = Math.hypot(dx, dy);
        expect(
          dist,
          `label collision between ${a.name} (${a.lng},${a.lat}) and ${b.name} (${b.lng},${b.lat}): dist=${dist.toFixed(2)}`
        ).toBeGreaterThan(1.45);
      }
    }
  });

  it('provides cartographic leader-line callouts for dense coastal & SAR regions including Taiwan', () => {
    for (const dense of ['天津', '上海', '台湾', '香港', '澳门']) {
      const c = CHINA_PROVINCE_CALLOUTS[dense];
      expect(c, `missing leader callout for ${dense}`).toBeDefined();
      expect(c.geoCoord).toHaveLength(2);
      expect(c.labelCoord).toHaveLength(2);
      const sep = Math.hypot(c.labelCoord[0] - c.geoCoord[0], c.labelCoord[1] - c.geoCoord[1]);
      expect(sep).toBeGreaterThan(1.0);
    }
  });

  it('renders all 34 province labels without hideOverlap suppression and keeps beacons off text', () => {
    const option = buildChinaMapChartOption({
      provinceStats: [
        { province: '广东省', uniqueVisitors: 26, events: 274, sharePercent: 52 },
        { province: '贵州省', uniqueVisitors: 8, events: 52, sharePercent: 16 },
        { province: '台湾省', uniqueVisitors: 2, events: 4, sharePercent: 4 },
        { province: '上海市', uniqueVisitors: 4, events: 4, sharePercent: 8 }
      ],
      selectedProvince: '',
      themeId: 'obsidian-warm',
      showAllLabels: true,
      showCounts: true
    });

    const series = Array.isArray(option.series) ? option.series : [];
    const labelSeries = series.find((s) => s.name === '省份标注') as
      | { data?: unknown[]; labelLayout?: { hideOverlap?: boolean } }
      | undefined;
    expect(labelSeries).toBeDefined();
    expect(labelSeries?.data).toHaveLength(34);
    // CRITICAL: Must NEVER enable hideOverlap on the 34 province labels!
    expect(labelSeries?.labelLayout?.hideOverlap).not.toBe(true);

    // Must NOT include center-blocking effectScatter series over province names
    const blockingEffect = series.find((s) => s.type === 'effectScatter');
    expect(blockingEffect).toBeUndefined();

    // Must include crisp leader lines for dense callouts
    const linesSeries = series.find((s) => s.type === 'lines') as { data?: unknown[] } | undefined;
    expect(linesSeries).toBeDefined();
    expect((linesSeries?.data || []).length).toBeGreaterThanOrEqual(5);
  });
});
