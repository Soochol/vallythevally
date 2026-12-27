import { vi } from "vitest";
import type { BarsQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { Period } from "../api/generated/Period";
import type { FeedRequest, MarketSocketLike, SubEvent } from "../feed/marketSocket";
import { barClosesAt } from "../lib/barClose";
import type { CustomDefinition } from "../lib/customDefinition";
import { minutePeriodMinutes } from "../lib/symbol";
import { useCustomIndicators } from "../stores/customIndicators";
import * as script from "../wasm/script/script.js";
import initIndicators, * as indicators from "../wasm/indicators/indicators.js";
import type { CellView, ChartController, ControllerDeps } from "./ChartController";
import { createChartControllerHarness, kst, pageOf } from "./chartControllerTestHarness";
import type { IndicatorAlertHit } from "./indicators/alertJudge";
import { createHub, type WorkerLike } from "./indicators/client";
import { Engines, type ScriptRuntime } from "./indicators/engines";
import type { FromWorker, ToWorker } from "./indicators/protocol";
import { scriptAdapter, wasmAdapter } from "./indicators/wasm";
import type { ChartSettings, IndicatorConfig } from "./settings";

const inlinedBytes = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (character) => character.charCodeAt(0));

export async function loadAlertWasm(): Promise<void> {
  const [{ default: indicatorsWasm }, { default: scriptWasm }] = await Promise.all([
    import("../wasm/indicators/indicators_bg.wasm?url&inline"),
    import("../wasm/script/script_bg.wasm?url&inline"),
  ]);
  await initIndicators({ module_or_path: inlinedBytes(indicatorsWasm) });
  await script.default({ module_or_path: inlinedBytes(scriptWasm) });
}

export function defineIndicator(id: string, source: string): void {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics.map((d) => d.message).join(" "));
  const definition: CustomDefinition = { name: id, source, ...analysis.indicator };
  const entry = { id, name: id, source, look: { place: null, plots: [] }, revision: 1, definition };
  useCustomIndicators.setState((state) => ({ status: "ready", entries: [...state.entries.filter((e) => e.id !== id), entry] }));
}

export const indicator = (id: string, patch: Partial<IndicatorConfig> = {}, params: Record<string, number> = {}): IndicatorConfig => ({
  id,
  spec: { kind: "custom", indicatorId: id, params, definition: null },
  panel: "price",
  visible: true,
  style: { colors: [], width: 1 },
  ...patch,
});

export const FIRST_BAR_T = kst("2026-01-05T09:00:00");

export function barAt(period: Period, index: number, close: number): Bar {
  const minutes = minutePeriodMinutes(period);
  const t = minutes === null ? kst("2020-01-06T00:00:00") + weekday(index) * 86_400 : FIRST_BAR_T + index * minutes * 60;
  return { t, o: close - 1, h: close + 2, l: close - 3, c: close, v: 1000 };
}

const weekday = (index: number) => Math.floor(index / 5) * 7 + (index % 5);

export interface RigOptions {
  readonly scripts?: () => Promise<ScriptRuntime>;
  readonly deps?: Partial<ControllerDeps>;
}

export const scriptRuntime = (): ScriptRuntime => scriptAdapter(script);

export function alertRig(ControllerClass: typeof ChartController, options: RigOptions = {}) {
  const hits: IndicatorAlertHit[] = [];
  const listeners = new Set<(event: SubEvent) => void>();
  const feeds: FeedRequest[] = [];
  const posted: ToWorker[] = [];
  let seq = 0;
  const server: { bars: Bar[] } = { bars: [] };

  const socket: MarketSocketLike = {
    subscribe: (_key, listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    subscribeFeed: (request) => {
      feeds.push(request);
      return () => { feeds.splice(feeds.indexOf(request), 1); };
    },
    watch: () => () => {},
    setWatch: () => {},
    onQuotes: () => () => {},
  };

  const open = createHub(() => {
    let engines: Engines;
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (message) => {
        posted.push(message);
        queueMicrotask(() => {
          const out = engines.handle(message);
          if (out) deliver(out);
        });
      },
    };
    const deliver = (data: FromWorker) => worker.onmessage?.({ data } as MessageEvent<FromWorker>);
    engines = new Engines(wasmAdapter(indicators), { load: options.scripts ?? (() => Promise.resolve(scriptRuntime())), emit: deliver });
    return worker;
  });

  const fetchPage = async (q: BarsQuery): Promise<BarsPage> => {
    const bars = q.before !== undefined ? [] : q.limit === 10 ? server.bars.slice(-10) : server.bars.slice();
    return { ...pageOf(q.period, bars, null, null, q.symbol), seq };
  };

  const harness = createChartControllerHarness(ControllerClass, {
    socket,
    indicators: open,
    fetchPage,
    fetchDaySummary: () => new Promise(() => {}),
    onIndicatorAlerts: (next) => { hits.push(...next); },
    ...options.deps,
  });

  const emit = (event: SubEvent) => {
    for (const listener of [...listeners]) listener(event);
  };
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
  };
  let period: Period = "1m";
  let shown: { symbol: string; settings: Partial<ChartSettings> } = { symbol: "005930", settings: {} };

  const apply = async (configs: IndicatorConfig[], overrides: Partial<CellView> = {}, settings: Partial<ChartSettings> = {}) => {
    period = overrides.period ?? period;
    shown = { symbol: overrides.symbol ?? shown.symbol, settings: { ...shown.settings, ...settings, indicators: configs, panels: [] } };
    harness.controller.apply(harness.view(period, { ...overrides, symbol: shown.symbol }, shown.settings));
    await settle();
  };

  const closesAtMs = (bar: Bar) => barClosesAt(bar.t, period) * 1000;

  return {
    ...harness,
    hits,
    feeds,
    posted,
    server,
    socket,
    settle,
    apply,
    emit,
    closesAtMs,
    hitTimes: () => hits.map((hit) => hit.t),
    async start(initial: Bar[], configs: IndicatorConfig[], overrides: Partial<CellView> = {}, settings: Partial<ChartSettings> = {}) {
      server.bars = initial.slice();
      period = overrides.period ?? period;
      vi.setSystemTime(barClosesAt(initial.at(-1)!.t, period) * 1000 + 500);
      await apply(configs, overrides, settings);
    },
    async live(bar: Bar) {
      emit({ type: "bar", sub: "s", seq: ++seq, bar });
      await settle();
    },
    async confirm(bar: Bar, flags: { incomplete?: true } = {}) {
      emit({ type: "confirmed", sub: "s", seq: ++seq, bar, ...flags });
      await settle();
    },
    async end(bar: Bar, flags: { incomplete?: true } = {}) {
      vi.setSystemTime(closesAtMs(bar));
      server.bars = [...server.bars.filter((held) => held.t !== bar.t), bar];
      await this.confirm(bar, flags);
    },
    async replaced(bars: Bar[]) {
      server.bars = bars.slice();
      emit({ type: "reload", sub: "s", seq: ++seq, reason: "replaced", from: null });
      await settle();
    },
    async resync() {
      emit({ type: "resync" });
      await settle();
    },
  };
}
