import { useLayoutEffect, useRef } from 'react';
import { init, use } from 'echarts/core';
import type { EChartsCoreOption, ECharts } from 'echarts/core';
import { BarChart, PieChart, LineChart } from 'echarts/charts';
import { TooltipComponent, GridComponent, MarkLineComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import s from './Research.module.css';

use([
  BarChart,
  PieChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  CanvasRenderer,
]);
export const colors = ['#8ad9bb', '#ebbb72', '#93bde6', '#df9078'];
export const paper = '#f2eddc';
export const axis = {
  axisLine: { show: false },
  axisTick: { show: false },
  axisLabel: { color: '#abc2b6', fontSize: 13 },
  splitLine: { lineStyle: { color: '#2a4338', type: 'dashed' } },
};
export const label = {
  show: true,
  position: 'top',
  color: paper,
  fontSize: 17,
  fontFamily: 'Georgia',
  fontWeight: 600,
};
export function Chart({
  option,
  title,
  height = 310,
  onPick,
  scrub = false,
}: {
  option: EChartsCoreOption;
  title: string;
  height?: number | string;
  onPick?: (index: number) => void;
  scrub?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<ECharts | null>(null);
  const firstPaint = useRef(true);
  const pick = useRef(onPick);
  pick.current = onPick;
  useLayoutEffect(() => {
    const element = container.current!;
    const chart = init(element);
    firstPaint.current = true;
    instance.current = chart;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const adapt = () => chart.setOption({ animation: !motion.matches && !scrub });
    motion.addEventListener('change', adapt);
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight &&
          (chart.getWidth() !== element.clientWidth || chart.getHeight() !== element.clientHeight)) {
        chart.resize({ animation: { duration: 0 } });
      }
    });
    observer.observe(element);
    if (scrub) {
      chart.getZr().on('click', (e) => {
        const pixel = [e.offsetX, e.offsetY];
        if (chart.containPixel({ gridIndex: 0 }, pixel))
          pick.current?.(Math.round(chart.convertFromPixel({ gridIndex: 0 }, pixel)[0]));
      });
    } else chart.on('click', (e) => pick.current?.(e.dataIndex));
    return () => {
      motion.removeEventListener('change', adapt);
      observer.disconnect();
      chart.dispose();
      instance.current = null;
    };
  }, [scrub]);
  useLayoutEffect(() => {
    instance.current?.setOption(
      {
        color: colors,
        // Updating a selected move must never restart ECharts' line reveal.
        animation: (!scrub || firstPaint.current) && !matchMedia('(prefers-reduced-motion: reduce)').matches,
        animationDuration: 410,
        animationEasing: 'cubicOut',
        animationEasingUpdate: 'cubicOut',
        animationDurationUpdate: scrub ? 0 : 230,
        textStyle: { color: paper },
        tooltip: {
          confine: true,
          hideDelay: 90,
          padding: [9, 12],
          renderMode: 'richText',
          backgroundColor: '#102a21',
          borderColor: '#507a67',
          textStyle: { color: paper },
        },
        ...option,
      },
      { replaceMerge: ['series'] },
    );
    firstPaint.current = false;
  }, [option, scrub]);
  return (
    <div
      ref={container}
      style={{ height, width: '100%', minWidth: 0, cursor: onPick ? 'pointer' : 'default' }}
      role="img"
      aria-label={title}
    />
  );
}

export function Ring({
  items,
  title,
  unit,
  onPick,
}: {
  items: [string, number][];
  title: string;
  unit: string;
  onPick?: (i: number) => void;
}) {
  const total = items.reduce((sum, r) => sum + r[1], 0);
  return (
    <div className={s.ring}>
      <div>
        <Chart
          title={title}
          height="100%"
          onPick={onPick}
          option={{
            series: [
              {
                type: 'pie',
                radius: ['64%', '82%'],
                label: { show: false },
                padAngle: 2,
                data: items.map(([name, value]) => ({ name, value })),
                emphasis: { scaleSize: 4 },
              },
            ],
          }}
        />
        <div className={s.center}>
          <strong>{total}</strong>
          {title}
        </div>
      </div>
      <div>
        {items.map(([name, value], i) => (
          <button className={s.item} key={name} disabled={!onPick} onClick={() => onPick?.(i)}>
            <span>
              <i style={{ background: colors[i] }} />
              {name}
            </span>
            <b style={{ color: colors[i] }}>
              {value} {unit}
            </b>
          </button>
        ))}
      </div>
    </div>
  );
}
