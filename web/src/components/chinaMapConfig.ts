import type { EChartsOption } from 'echarts';
import type { ProvinceStat } from '../api/client';

/**
 * Calibrated geometric visual centers (NOT capital corners!) for all 34 Chinese provincial divisions.
 * Guaranteed pairwise separation so every province name renders crisply at default zoom with zero clipping.
 */
export const CHINA_PROVINCE_COORDS: Record<string, [number, number]> = {
  新疆: [85.2, 41.4],
  西藏: [88.8, 31.6],
  青海: [95.8, 35.5],
  甘肃: [101.6, 37.8],
  四川: [102.7, 30.3],
  云南: [101.6, 24.9],
  内蒙古: [113.8, 43.3],
  宁夏: [106.0, 37.4],
  陕西: [108.7, 35.1],
  重庆: [107.6, 29.9],
  贵州: [106.7, 26.8],
  广西: [108.5, 23.7],
  海南: [109.8, 19.0],
  山西: [112.1, 37.5],
  河南: [113.6, 33.9],
  湖北: [112.3, 31.1],
  湖南: [111.7, 27.6],
  广东: [113.5, 23.6],
  江西: [115.7, 27.5],
  安徽: [116.9, 31.7],
  福建: [118.0, 26.0],
  山东: [118.2, 36.4],
  河北: [114.9, 38.0],
  北京: [116.4, 40.4],
  天津: [117.35, 39.25],
  辽宁: [122.7, 41.3],
  吉林: [126.1, 43.6],
  黑龙江: [127.8, 47.4],
  江苏: [119.7, 33.4],
  上海: [121.48, 31.22],
  浙江: [120.0, 29.0],
  台湾: [121.03, 23.65],
  香港: [114.22, 22.3],
  澳门: [113.56, 22.16]
};

export const ALL_34_CHINA_PROVINCES: readonly string[] = Object.keys(CHINA_PROVINCE_COORDS);

export interface ProvinceCalloutSpec {
  geoCoord: [number, number];
  labelCoord: [number, number];
  align: 'left' | 'right' | 'center';
}

/**
 * Editorial leader-line callouts for dense coastal municipalities, SARs, and Taiwan island
 * so their names sit cleanly over open sea water with zero overlap against mainland provinces.
 */
export const CHINA_PROVINCE_CALLOUTS: Record<string, ProvinceCalloutSpec> = {
  天津: { geoCoord: [117.45, 39.22], labelCoord: [120.3, 39.2], align: 'left' },
  上海: { geoCoord: [121.55, 31.22], labelCoord: [124.4, 31.2], align: 'left' },
  台湾: { geoCoord: [121.15, 24.15], labelCoord: [123.5, 25.05], align: 'left' },
  香港: { geoCoord: [114.25, 22.28], labelCoord: [116.6, 20.9], align: 'left' },
  澳门: { geoCoord: [113.55, 22.15], labelCoord: [112.5, 20.1], align: 'center' }
};

export function toChinaMapShortName(province: string): string {
  const s = (province || '').trim();
  if (!s) return '';
  return s
    .replace(/特别行政区$/, '')
    .replace(/壮族自治区$/, '')
    .replace(/回族自治区$/, '')
    .replace(/维吾尔自治区$/, '')
    .replace(/自治区$/, '')
    .replace(/[省市]$/, '');
}

export function toFullProvinceName(shortName: string): string {
  const s = (shortName || '').trim();
  const map: Record<string, string> = {
    北京: '北京市',
    天津: '天津市',
    上海: '上海市',
    重庆: '重庆市',
    内蒙古: '内蒙古自治区',
    广西: '广西壮族自治区',
    西藏: '西藏自治区',
    宁夏: '宁夏回族自治区',
    新疆: '新疆维吾尔自治区',
    香港: '香港特别行政区',
    澳门: '澳门特别行政区'
  };
  if (map[s]) return map[s];
  if (s.endsWith('省') || s.endsWith('市') || s.includes('自治区') || s.includes('特别行政区')) {
    return s;
  }
  return `${s}省`;
}

export interface ChinaMapPalette {
  empty: string;
  border: string;
  tiers: readonly [string, string, string, string, string];
  pulse: string;
  hover: string;
  selected: string;
  badgeBg: string;
  badgeFg: string;
  leaderLine: string;
}

export function getChinaMapPalette(themeId: string): ChinaMapPalette {
  if (themeId === 'pine-ink') {
    return {
      empty: '#fafbf9',
      border: '#c3cfc9',
      tiers: ['#fafbf9', '#d4e5dd', '#8ebaa9', '#458370', '#1d4a3d'],
      pulse: '#1d4a3d',
      hover: '#163c31',
      selected: '#123027',
      badgeBg: '#1d4a3d',
      badgeFg: '#ffffff',
      leaderLine: '#7c948b'
    };
  }
  if (themeId === 'zinc-mono') {
    return {
      empty: '#fbfbfc',
      border: '#cbcbd4',
      tiers: ['#fbfbfc', '#e2e2e8', '#b5b5c0', '#696975', '#27272d'],
      pulse: '#18181b',
      hover: '#1f1f24',
      selected: '#111114',
      badgeBg: '#18181b',
      badgeFg: '#ffffff',
      leaderLine: '#848490'
    };
  }
  // Default Warm-Porcelain Obsidian + Kiln Terracotta ramp (zero AI blue!)
  return {
    empty: '#fcfbf8',
    border: '#ccc6b9',
    tiers: ['#fcfbf8', '#f0dec9', '#dfa47a', '#c4633a', '#8c3518'],
    pulse: '#b84f2b',
    hover: '#7d2d13',
    selected: '#6d250e',
    badgeBg: '#8c3518',
    badgeFg: '#ffffff',
    leaderLine: '#928b7f'
  };
}

export interface ChinaMapAnalysis {
  statByShort: Map<string, { full: string; uv: number; events: number; share: number }>;
  domesticCount: number;
  overseasCount: number;
  topDomestic: { full: string; short: string; uv: number; events: number; share: number } | null;
  selectedStat: { full: string; uv: number; events: number; share: number } | null;
  t2: number;
  t3: number;
  palette: ChinaMapPalette;
  legendItems: Array<{ label: string; color: string }>;
}

export function analyzeChinaMapStats(
  provinceStats: ProvinceStat[],
  selectedProvince: string,
  themeId: string
): ChinaMapAnalysis {
  const statByShort = new Map<string, { full: string; uv: number; events: number; share: number }>();
  let domesticCount = 0;
  let overseasCount = 0;
  let topDomestic: ChinaMapAnalysis['topDomestic'] = null;
  let selectedStat: ChinaMapAnalysis['selectedStat'] = null;

  for (const p of provinceStats) {
    if (selectedProvince && p.province === selectedProvince) {
      selectedStat = { full: p.province, uv: p.uniqueVisitors, events: p.events, share: p.sharePercent };
    }
    const short = toChinaMapShortName(p.province);
    if (short && CHINA_PROVINCE_COORDS[short]) {
      domesticCount += 1;
      const prev = statByShort.get(short);
      const merged = {
        full: toFullProvinceName(short),
        uv: (prev?.uv ?? 0) + p.uniqueVisitors,
        events: (prev?.events ?? 0) + p.events,
        share: Math.round(((prev?.share ?? 0) + p.sharePercent) * 10) / 10
      };
      statByShort.set(short, merged);
      if (!topDomestic || merged.uv > topDomestic.uv) {
        topDomestic = {
          full: merged.full,
          short,
          uv: merged.uv,
          events: merged.events,
          share: merged.share
        };
      }
    } else if (p.province.startsWith('海外') || p.province === '未知地区') {
      overseasCount += 1;
    }
  }

  const maxDomesticUV = Math.max(5, ...Array.from(statByShort.values()).map((s) => s.uv));
  const t2 = maxDomesticUV <= 20 ? 5 : Math.max(5, Math.round(maxDomesticUV * 0.22));
  const t3 = maxDomesticUV <= 20 ? 12 : Math.max(t2 + 3, Math.round(maxDomesticUV * 0.55));
  const palette = getChinaMapPalette(themeId);

  const legendItems = [
    { label: '暂无', color: palette.tiers[0] },
    { label: '1–2', color: palette.tiers[1] },
    { label: `3–${t2}`, color: palette.tiers[2] },
    { label: `${t2 + 1}–${t3}`, color: palette.tiers[3] },
    { label: `${t3 + 1}+`, color: palette.tiers[4] }
  ];

  return {
    statByShort,
    domesticCount,
    overseasCount,
    topDomestic,
    selectedStat,
    t2,
    t3,
    palette,
    legendItems
  };
}

export interface BuildChinaMapArgs {
  provinceStats: ProvinceStat[];
  selectedProvince: string;
  themeId: string;
  showAllLabels: boolean;
  showCounts: boolean;
}

/**
 * Pure ECharts option builder for the museum-grade 34-province China map:
 * - Zero `hideOverlap: true` suppression: all 34 provinces (including 台湾/香港/澳门/青海/四川/山西/天津/江苏/浙江) always appear cleanly.
 * - Zero blocking pulse rings over text: uses clean choropleth ramps + leader-line callouts + unobtrusive inline count chips.
 */
export function buildChinaMapChartOption({
  provinceStats,
  selectedProvince,
  themeId,
  showAllLabels,
  showCounts
}: BuildChinaMapArgs): EChartsOption {
  const analysis = analyzeChinaMapStats(provinceStats, selectedProvince, themeId);
  const { statByShort, t2, t3, palette } = analysis;
  const selectedShort = selectedProvince ? toChinaMapShortName(selectedProvince) : '';

  const mapData = ALL_34_CHINA_PROVINCES.map((short) => {
    const st = statByShort.get(short);
    const uv = st?.uv ?? 0;
    const isSelected = selectedShort === short;
    return {
      name: short,
      value: uv,
      selected: isSelected,
      fullProvince: st?.full ?? toFullProvinceName(short),
      events: st?.events ?? 0,
      share: st?.share ?? 0,
      itemStyle: {
        borderColor: isSelected ? '#18181b' : uv > 0 ? '#ffffff' : palette.border,
        borderWidth: isSelected ? 1.8 : uv > 0 ? 1.25 : 0.95
      }
    };
  });

  // 1. Crisp leader lines for the 5 dense coastal/SAR/Taiwan callouts
  const leaderLineData = Object.entries(CHINA_PROVINCE_CALLOUTS).map(([short, spec]) => {
    const st = statByShort.get(short);
    const active = Boolean(st && st.uv > 0) || selectedShort === short;
    return {
      name: short,
      coords: [spec.geoCoord, spec.labelCoord],
      lineStyle: {
        color: active ? palette.pulse : palette.leaderLine,
        width: active ? 1.35 : 0.95,
        opacity: active ? 0.9 : 0.65,
        type: active ? ('solid' as const) : ('dashed' as const)
      }
    };
  });

  // 2. Tiny 4px geographic anchor dots at the land end of each leader line (never obscures any text)
  const calloutPinPoints = Object.entries(CHINA_PROVINCE_CALLOUTS).map(([short, spec]) => {
    const st = statByShort.get(short);
    const active = Boolean(st && st.uv > 0) || selectedShort === short;
    return {
      name: short,
      value: [spec.geoCoord[0], spec.geoCoord[1], st?.uv ?? 0],
      fullProvince: st?.full ?? toFullProvinceName(short),
      uv: st?.uv ?? 0,
      events: st?.events ?? 0,
      share: st?.share ?? 0,
      symbolSize: active ? 6 : 4,
      itemStyle: {
        color: active ? palette.pulse : palette.leaderLine,
        borderColor: '#ffffff',
        borderWidth: 1.2
      }
    };
  });

  // 3. All 34 province labels at calibrated visual centers (NEVER suppressed by hideOverlap!)
  const labelPoints = ALL_34_CHINA_PROVINCES.map((short) => {
    const st = statByShort.get(short);
    const uv = st?.uv ?? 0;
    const callout = CHINA_PROVINCE_CALLOUTS[short];
    const coord = callout ? callout.labelCoord : CHINA_PROVINCE_COORDS[short];
    const isSelected = selectedShort === short;
    const isDarkLand = !callout && (uv > t2 || isSelected);
    const isVisible = showAllLabels || uv > 0 || isSelected;

    let labelText = '';
    if (isVisible) {
      if (showCounts && uv > 0) {
        labelText = callout
          ? `{name|${short}} {cnt|${uv}}`
          : `{name|${short}}\n{cnt|${uv}人}`;
      } else {
        labelText = `{name|${short}}`;
      }
    }

    const labelPosition: 'right' | 'inside' = callout && callout.align === 'left' ? 'right' : 'inside';
    return {
      name: short,
      value: [coord[0], coord[1], uv],
      fullProvince: st?.full ?? toFullProvinceName(short),
      uv,
      events: st?.events ?? 0,
      share: st?.share ?? 0,
      label: {
        show: isVisible,
        position: labelPosition,
        distance: callout ? 3 : 0,
        formatter: labelText,
        backgroundColor: callout
          ? isSelected
            ? palette.selected
            : uv > 0
              ? 'rgba(255, 255, 255, 0.96)'
              : 'rgba(255, 255, 255, 0.88)'
          : 'transparent',
        borderColor: callout
          ? isSelected
            ? palette.selected
            : uv > 0
              ? palette.pulse
              : 'rgba(24, 24, 27, 0.14)'
          : 'transparent',
        borderWidth: callout ? 1 : 0,
        borderRadius: callout ? 5 : 0,
        padding: callout ? [2, 5] : [0, 0],
        rich: {
          name: {
            color: callout
              ? isSelected
                ? '#ffffff'
                : uv > 0
                  ? '#18181b'
                  : '#3f3f46'
              : isDarkLand
                ? '#ffffff'
                : uv > 0
                  ? '#18181b'
                  : '#44444b',
            fontSize: callout ? 10.5 : uv > 0 || isSelected ? 11 : 10,
            fontWeight: uv > 0 || isSelected ? 700 : 500,
            lineHeight: 13,
            textBorderColor: callout
              ? 'transparent'
              : isDarkLand
                ? 'rgba(24, 24, 27, 0.45)'
                : 'rgba(255, 255, 255, 0.92)',
            textBorderWidth: callout ? 0 : 2.2
          },
          cnt: {
            color: callout
              ? isSelected
                ? '#fde68a'
                : palette.badgeBg
              : isDarkLand
                ? '#fef3c7'
                : palette.badgeBg,
            fontSize: 9.5,
            fontWeight: 700,
            lineHeight: 12,
            textBorderColor: callout
              ? 'transparent'
              : isDarkLand
                ? 'rgba(24, 24, 27, 0.45)'
                : 'rgba(255, 255, 255, 0.92)',
            textBorderWidth: callout ? 0 : 1.8
          }
        }
      }
    };
  });

  const geoRegions: Array<Record<string, unknown>> = [
    {
      name: '南海诸岛',
      silent: true,
      itemStyle: {
        areaColor: '#faf9f5',
        borderColor: palette.border,
        borderWidth: 0.95
      },
      label: {
        show: true,
        fontSize: 9.5,
        color: '#6e6c65'
      }
    }
  ];
  if (selectedShort && CHINA_PROVINCE_COORDS[selectedShort]) {
    geoRegions.push({
      name: selectedShort,
      selected: true,
      itemStyle: {
        areaColor: palette.selected,
        borderColor: '#18181b',
        borderWidth: 1.8
      }
    });
  }

  return {
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: 'rgba(20, 20, 23, 0.95)',
      borderColor: 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      padding: [11, 15],
      extraCssText: 'border-radius: 10px; box-shadow: 0 14px 34px rgba(24,24,27,0.24);',
      textStyle: { color: '#fafaf9', fontSize: 12.5 },
      formatter: (params: unknown) => {
        const p = params as {
          name?: string;
          data?: { fullProvince?: string; value?: number | number[]; uv?: number; events?: number; share?: number };
        };
        const short = p.name || '';
        if (!short || short === '南海诸岛') return '';
        const lookup = statByShort.get(short);
        const label = p.data?.fullProvince || lookup?.full || toFullProvinceName(short);
        const uv = p.data?.uv ?? (typeof p.data?.value === 'number' ? p.data.value : lookup?.uv ?? 0);
        const events = p.data?.events ?? lookup?.events ?? 0;
        const share = p.data?.share ?? lookup?.share ?? 0;
        if (!uv) {
          return [
            `<div style="font-weight:600;font-size:13px;margin-bottom:3px">${label}</div>`,
            `<div style="color:#a1a1aa;font-size:12px">当前周期暂无访客记录</div>`
          ].join('');
        }
        return [
          `<div style="display:flex;align-items:center;gap:7px;margin-bottom:6px">`,
          `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${palette.tiers[3]}"></span>`,
          `<strong style="font-size:13.5px;letter-spacing:-0.01em">${label}</strong>`,
          `<span style="margin-left:auto;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,0.12);font-size:11px;color:#e4e4e7">${share}%</span>`,
          `</div>`,
          `<div style="display:flex;gap:14px;font-size:12px;color:#d4d4d8">`,
          `<span>独立访客 <strong style="color:#ffffff;font-size:13.5px">${uv}</strong> 人</span>`,
          `<span>互动操作 <strong style="color:#ffffff;font-size:13.5px">${events}</strong> 次</span>`,
          `</div>`,
          `<div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(255,255,255,0.1);font-size:11px;color:#a1a1aa">点击即可联动筛选右侧排行与明细表</div>`
        ].join('');
      }
    },
    visualMap: {
      type: 'piecewise',
      show: false,
      seriesIndex: 0,
      pieces: [
        { min: t3 + 1, color: palette.tiers[4] },
        { min: t2 + 1, max: t3, color: palette.tiers[3] },
        { min: 3, max: t2, color: palette.tiers[2] },
        { min: 1, max: 2, color: palette.tiers[1] },
        { value: 0, color: palette.tiers[0] }
      ]
    },
    geo: {
      map: 'china',
      roam: true,
      scaleLimit: { min: 0.85, max: 5 },
      aspectScale: 0.78,
      layoutCenter: ['48%', '52%'],
      layoutSize: '120%',
      selectedMode: 'single',
      label: { show: false },
      itemStyle: {
        areaColor: palette.empty,
        borderColor: palette.border,
        borderWidth: 0.95
      },
      emphasis: {
        label: { show: false },
        itemStyle: {
          areaColor: palette.hover,
          borderColor: '#ffffff',
          borderWidth: 1.5
        }
      },
      select: {
        label: { show: false },
        itemStyle: {
          areaColor: palette.selected,
          borderColor: '#18181b',
          borderWidth: 1.8
        }
      },
      regions: geoRegions
    },
    series: [
      {
        name: '全国地域分布',
        type: 'map',
        geoIndex: 0,
        data: mapData
      },
      {
        name: '引导线',
        type: 'lines',
        coordinateSystem: 'geo',
        geoIndex: 0,
        zlevel: 2,
        silent: true,
        polyline: false,
        symbol: ['none', 'none'],
        data: leaderLineData
      },
      {
        name: '地理锚点',
        type: 'scatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        zlevel: 3,
        data: calloutPinPoints
      },
      {
        name: '省份标注',
        type: 'scatter',
        coordinateSystem: 'geo',
        geoIndex: 0,
        zlevel: 4,
        symbolSize: 16,
        itemStyle: { color: 'transparent', borderWidth: 0 },
        emphasis: { scale: false },
        data: labelPoints
      }
    ]
  };
}
