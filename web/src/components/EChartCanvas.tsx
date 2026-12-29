import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, EffectScatterChart, LineChart, LinesChart, MapChart, PieChart, ScatterChart } from 'echarts/charts';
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
  LinesChart,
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

export {
  ALL_34_CHINA_PROVINCES,
  CHINA_PROVINCE_CALLOUTS,
  CHINA_PROVINCE_COORDS,
  toChinaMapShortName,
  toFullProvinceName
} from './chinaMapConfig';

let chinaMapRegistered = false;

export async function ensureChinaMapRegistered(): Promise<void> {
  if (chinaMapRegistered) return;
  const mod = await import('china-map-geojson/lib/china.js');
  const geo = (mod as unknown as { default?: unknown }).default || mod;
  echarts.registerMap('china', geo as Parameters<typeof echarts.registerMap>[1]);
  chinaMapRegistered = true;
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
