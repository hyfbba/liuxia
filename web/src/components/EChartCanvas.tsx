import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, EffectScatterChart, LineChart, MapChart, PieChart, ScatterChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GeoComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent
} from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';

echarts.use([
  BarChart,
  EffectScatterChart,
  LineChart,
  MapChart,
  PieChart,
  ScatterChart,
  DataZoomComponent,
  GeoComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
  LabelLayout,
  CanvasRenderer
]);

export const CHINA_PROVINCE_COORDS: Record<string, [number, number]> = {
  北京: [116.4, 39.9],
  天津: [117.2, 39.13],
  河北: [114.51, 38.04],
  山西: [112.55, 37.87],
  内蒙古: [111.75, 40.84],
  辽宁: [123.43, 41.8],
  吉林: [125.32, 43.82],
  黑龙江: [126.64, 45.75],
  上海: [121.47, 31.23],
  江苏: [118.8, 32.06],
  浙江: [120.15, 30.28],
  安徽: [117.28, 31.86],
  福建: [119.3, 26.08],
  江西: [115.86, 28.68],
  山东: [117.0, 36.67],
  河南: [113.65, 34.76],
  湖北: [114.3, 30.59],
  湖南: [112.94, 28.23],
  广东: [113.26, 23.13],
  广西: [108.37, 22.82],
  海南: [110.2, 20.04],
  重庆: [106.55, 29.56],
  四川: [104.07, 30.67],
  贵州: [106.71, 26.57],
  云南: [102.71, 25.04],
  西藏: [91.11, 29.65],
  陕西: [108.94, 34.34],
  甘肃: [103.83, 36.06],
  青海: [101.78, 36.62],
  宁夏: [106.23, 38.49],
  新疆: [87.62, 43.79],
  台湾: [121.52, 25.03],
  香港: [114.17, 22.32],
  澳门: [113.54, 22.19]
};

let chinaMapRegistered = false;

export async function ensureChinaMapRegistered(): Promise<void> {
  if (chinaMapRegistered) return;
  const mod = await import('china-map-geojson/lib/china.js');
  const geo = (mod as unknown as { default?: unknown }).default || mod;
  echarts.registerMap('china', geo as Parameters<typeof echarts.registerMap>[1]);
  chinaMapRegistered = true;
}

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

interface EChartCanvasProps {
  option: EChartsOption;
  height?: number;
  ariaLabel: string;
  needChinaMap?: boolean;
  resetTrigger?: number;
  onChartClick?: (params: { name?: string; seriesName?: string; value?: unknown }) => void;
}

export function EChartCanvas({
  option,
  height = 300,
  ariaLabel,
  needChinaMap = false,
  resetTrigger = 0,
  onChartClick
}: EChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onChartClick);
  const prevResetRef = useRef(resetTrigger);
  clickHandlerRef.current = onChartClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let disposed = false;
    let ro: ResizeObserver | null = null;

    const mount = async () => {
      if (needChinaMap) {
        await ensureChinaMapRegistered();
      }
      if (disposed || !containerRef.current) return;
      const chart = echarts.init(containerRef.current, undefined, { renderer: 'canvas' });
      instanceRef.current = chart;
      chart.setOption(option, { notMerge: true });
      chart.on('click', (params) => {
        clickHandlerRef.current?.({
          name: typeof params.name === 'string' ? params.name : undefined,
          seriesName: typeof params.seriesName === 'string' ? params.seriesName : undefined,
          value: params.value
        });
      });

      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => {
          if (!disposed) chart.resize();
        });
        ro.observe(containerRef.current);
      }
    };

    void mount();

    return () => {
      disposed = true;
      ro?.disconnect();
      if (instanceRef.current) {
        instanceRef.current.dispose();
        instanceRef.current = null;
      }
    };
  }, [needChinaMap]);

  useEffect(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    const isExplicitReset = prevResetRef.current !== resetTrigger;
    prevResetRef.current = resetTrigger;
    if (isExplicitReset) {
      chart.setOption(option, { notMerge: true });
    } else {
      // Smooth partial update preserves map zoom/pan, dataZoom slider, and active tooltips during live auto-refresh
      chart.setOption(option, { notMerge: false, replaceMerge: ['series'], lazyUpdate: true });
    }
  }, [option, resetTrigger]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      style={{ inlineSize: '100%', blockSize: height, minBlockSize: height }}
    />
  );
}
