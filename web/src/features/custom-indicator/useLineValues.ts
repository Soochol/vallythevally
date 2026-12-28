import { useEffect, useRef } from "react";
import type { ChartScriptInputs } from "../../chart/indicators/protocol";
import { firstAtOrAfter } from "../../chart/indicators/replayFuture";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import type { ScriptIndicator } from "../../wasm/script/script";
import { probeChart, type ChartFocus, type ChartProbe } from "./chartProbe";
import type { IndicatorLanguage } from "./indicatorLanguage";
import { valueRows, type LineStep, type ValueRow } from "./lineValues";
import type { PlotLook } from "./types";
import type { ValueColumn } from "./valueColumn";

export interface LineValuesInput {
  readonly cellId: WindowId | null;
  readonly language: IndicatorLanguage | null;
  readonly drawn: { readonly indicator: ScriptIndicator; readonly source: string } | null;
  readonly source: string;
  readonly broken: boolean;
  readonly params: Readonly<Record<string, number>>;
  readonly plots: readonly PlotLook[];
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function useLineValues(column: ValueColumn, input: LineValuesInput): void {
  const latest = useRef(input);
  latest.current = input;
  const probe = useRef<ChartProbe | null>(null);
  const held = useRef<{ inputs: ChartScriptInputs | null; focus: ChartFocus; steps: readonly LineStep[]; rows: ReadonlyMap<number, ValueRow> }>({ inputs: null, focus: { range: null, cursor: null }, steps: [], rows: new Map() });

  const show = () => {
    const { inputs, focus, rows } = held.current;
    const bars = inputs?.bars ?? [];
    const last = Math.max(0, bars.length - 1);
    const from = focus.range ? clamp(Math.floor(focus.range.from), 0, last) : 0;
    const to = focus.range ? clamp(Math.ceil(focus.range.to) + 1, from + 1, last + 1) : bars.length;
    const cursor = focus.cursor === null ? null : clamp(firstAtOrAfter(bars, focus.cursor), 0, last);
    column.show({ rows, from, to, cursor, last, stale: latest.current.broken });
  };

  const style = () => {
    const { drawn, plots } = latest.current;
    const { inputs, steps } = held.current;
    held.current.rows = drawn && inputs ? valueRows(drawn.source, steps, drawn.indicator, plots, isIndexCode(inputs.symbol)) : new Map();
    show();
  };

  const compute = () => {
    const { language, drawn, params } = latest.current;
    const { inputs } = held.current;
    held.current.steps = language && drawn && inputs ? language.trace(drawn.source, params, inputs) : [];
    style();
  };

  useEffect(() => {
    if (input.cellId === null) return;
    let queued = 0;
    const opened = probeChart(
      input.cellId,
      () => latest.current.drawn?.indicator.series ?? [],
      (inputs) => {
        held.current.inputs = inputs;
        queued ||= requestAnimationFrame(() => {
          queued = 0;
          compute();
        });
      },
      (focus) => {
        held.current.focus = focus;
        show();
      },
    );
    probe.current = opened;
    return () => {
      cancelAnimationFrame(queued);
      opened.dispose();
      probe.current = null;
    };
  }, [input.cellId]);

  useEffect(() => probe.current?.refresh(), [input.language, input.drawn?.source, JSON.stringify(input.params)]);
  useEffect(style, [JSON.stringify(input.plots)]);
  useEffect(show, [input.source, input.broken]);
}
