import type { UTCTimestamp } from "lightweight-charts";
import type { ChartController } from "../../chart/ChartController";
import type { ChartScriptInputs } from "../../chart/indicators/protocol";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import { fromChartTime } from "../../lib/time";
import { controllerFor, subscribeControllers } from "../grid/controllers";

export interface ChartFocus {
  readonly range: { readonly from: number; readonly to: number } | null;
  readonly cursor: UnixSeconds | null;
}

export interface ChartProbe {
  refresh(): void;
  dispose(): void;
}

const SAMPLE_MS = 500;

type Columns = Readonly<Record<string, ArrayLike<number>>>;

const sameColumn = (a: ArrayLike<number>, b: ArrayLike<number> | undefined): boolean => {
  if (b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
};

const sameColumns = (a: Columns, b: Columns): boolean => {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => sameColumn(a[name]!, b[name]));
};

function markOf({ period, symbol, bars }: ChartScriptInputs): string {
  const last = bars.at(-1);
  return [symbol, period, bars.length, bars[0]?.t, last?.t, last?.o, last?.h, last?.l, last?.c, last?.v, last?.a].join();
}

function sameInputs(a: ChartScriptInputs, mark: string, b: ChartScriptInputs): boolean {
  const frames = Object.keys(a.frames);
  return (
    markOf(a) === mark &&
    sameColumns(a.materials as Columns, b.materials as Columns) &&
    frames.length === Object.keys(b.frames).length &&
    frames.every((code) => b.frames[code] !== undefined && sameColumns(a.frames[code] as unknown as Columns, b.frames[code] as unknown as Columns))
  );
}

export function probeChart(cellId: WindowId, series: () => readonly string[], onInputs: (inputs: ChartScriptInputs | null) => void, onFocus: (focus: ChartFocus) => void): ChartProbe {
  let held: ChartController | undefined;
  let detach = () => {};
  let seen: { inputs: ChartScriptInputs; mark: string } | null = null;
  let focus: ChartFocus = { range: null, cursor: null };

  const sample = () => {
    const inputs = held?.scriptInputs(series()) ?? null;
    if (inputs === null || inputs.bars.length === 0) {
      if (seen === null) return;
      seen = null;
      return onInputs(null);
    }
    if (seen && sameInputs(inputs, seen.mark, seen.inputs)) return;
    seen = { inputs, mark: markOf(inputs) };
    onInputs(inputs);
  };

  const look = (patch: Partial<ChartFocus>) => {
    focus = { ...focus, ...patch };
    onFocus(focus);
  };

  const bind = () => {
    const controller = controllerFor(cellId);
    if (controller === held) return;
    detach();
    detach = () => {};
    held = controller;
    if (!controller) return sample();
    const unwatchViewport = controller.subscribeViewport(sample);
    const unwatchChart = controller.attach(({ chart }) => {
      const onCrosshair: Parameters<typeof chart.subscribeCrosshairMove>[0] = ({ time }) => look({ cursor: typeof time === "number" ? fromChartTime(time as UTCTimestamp) : null });
      const onRange = () => look({ range: chart.timeScale().getVisibleLogicalRange() });
      chart.subscribeCrosshairMove(onCrosshair);
      chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
      onRange();
      return {
        reattach() {},
        dispose() {
          chart.unsubscribeCrosshairMove(onCrosshair);
          chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        },
      };
    });
    detach = () => {
      unwatchViewport();
      unwatchChart();
    };
    sample();
  };

  const unwatch = subscribeControllers(bind);
  bind();
  const timer = setInterval(sample, SAMPLE_MS);

  return {
    refresh() {
      seen = null;
      sample();
    },
    dispose() {
      clearInterval(timer);
      unwatch();
      detach();
    },
  };
}
