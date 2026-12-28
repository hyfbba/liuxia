import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, FunnelChart, GaugeChart, LineChart, MapChart, PieChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GeoComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';

echarts.use([
  BarChart,
  FunnelChart,
  GaugeChart,
  LineChart,
  MapChart,
  PieChart,
  DataZoomComponent,
  GeoComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer
]);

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
  onChartClick?: (params: { name?: string; seriesName?: string; value?: unknown }) => void;
}

export function EChartCanvas({
  option,
  height = 300,
  ariaLabel,
  needChinaMap = false,
  onChartClick
}: EChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onChartClick);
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
    chart.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      style={{ inlineSize: '100%', blockSize: height, minBlockSize: height }}
    />
  );
}
