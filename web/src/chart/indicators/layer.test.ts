import type { IChartApi, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import type { MaterialFeedDeps } from "./materialFeeds";
import type { LineInfo, OutputId } from "./protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery } from "../../api/bars";
import { ApiRequestError } from "../../api/http";
import type { SubEvent } from "../../feed/marketSocket";
import { Engines, type ScriptRuntime } from "./engines";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { FinancialPoint } from "../../api/generated/FinancialPoint";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { normalizeHex, PALETTE_HEX } from "../../lib/colors";
import type { History } from "../barFeed";
import { trackedValuesOf } from "../legendShapes";
import { DEFAULT_FLOW_BAR_OPACITY, type IndicatorConfig, type Panel } from "../settings";
import { mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import { toChartTime } from "../../lib/time";
import { createHub, type PortListener, type WorkerLike } from "./client";
import { formatPrice, formatVolume } from "../../lib/format";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import type { QuoteState, QuoteView } from "../quotes/feed";
import { INDICATOR_COLORS, specLines } from "./kinds";
import { IndicatorLayer } from "./layer";
import "./customExtras";
import "./materialFeeds";
import type { MicroFamilyDeps } from "./microFamily";
import type { FromWorker, LineDraw, ToWorker } from "./protocol";

interface Datum {
  time: number;
  value?: number;
  base?: number;
  connect?: boolean;
  break?: boolean;
  color?: string;
}

class FakeSeries {
  data: Datum[] = [];
  readonly sets: Datum[][] = [];
  readonly rejected: string[] = [];
  readonly options: object[] = [];
  readonly scaleOptions: object[] = [];
  pane = 0;
  order: number | undefined;
  failNextUpdate = false;

  get setDataCalls(): number {
    return this.sets.length;
  }

  setData(data: Datum[]): void {
    this.data = [...data];
    this.sets.push(this.data);
  }

  update(d: Datum, historical = false): void {
    if (this.failNextUpdate) {
      this.failNextUpdate = false;
      throw new Error("시리즈가 실패함");
    }
    const last = this.data[this.data.length - 1];
    if (historical && last && d.time < last.time) {
      const old = this.data.findIndex((known) => known.time === d.time);
      if (old >= 0) this.data[old] = d;
      return;
    }
    if (last && d.time < last.time) {
      const rejected = `${d.time} < ${last.time}`;
      this.rejected.push(rejected);
      throw new Error(`Cannot update oldest data: ${rejected}`);
    }
    if (last?.time === d.time) this.data[this.data.length - 1] = d;
    else this.data.push(d);
  }

  applyOptions(options: object): void {
    this.options.push(options);
  }
  priceScale() {
    return { applyOptions: (options: object) => this.scaleOptions.push(options) };
  }
  priceLines = 0;
  createPriceLine() {
    this.priceLines++;
    return { applyOptions() {} };
  }
  removePriceLine() {
    this.priceLines--;
  }
  attachPrimitive(_primitive?: ISeriesPrimitive<Time>) {}
  detachPrimitive(_primitive?: ISeriesPrimitive<Time>) {}
  seriesOrder(): number {
    return this.order ?? -1;
  }
  setSeriesOrder(order: number) {
    this.order = order;
  }
  dataByIndex(index: number): Datum | null {
    return this.data[index] ?? null;
  }
  priceFormatter(): { format(value: number): string } {
    for (let i = this.options.length - 1; i >= 0; i--) {
      const opt = this.options[i] as { priceFormat?: { formatter?: (value: number) => string } };
      if (opt.priceFormat?.formatter) return { format: opt.priceFormat.formatter };
    }
    return { format: (value: number) => String(value) };
  }
}

const TOKENS = {
  chartBg: "#15181C",
  text2: "text2",
  line: "line",
  fontSize: 11,
  fontFamily: "sans",
  up: "#FF6B78",
  down: "#5B9BFF",
  upVol: "upVol",
  downVol: "downVol",
  candleUp: "#F84B54",
  candleDown: "#3689F7",
  candleUpDim: "#5B3336",
  candleDownDim: "#304460",
  candleUpVolDim: "#362528",
  candleDownVolDim: "#222D3C",
  ind: { "ind-1": "#FEC1A6" },
  pal: PALETTE_HEX.dark,
} as unknown as ThemeTokens;

const T0 = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
const at = (minute: number): UnixSeconds => T0 + minute * 60;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const close = (minute: number) => 100 + minute;
const bar = (minute: number, c = close(minute)): Bar => ({ t: at(minute), o: 100, h: 110, l: 90, c, v: 1000 });
const set = (minutes: number[], v: number): LineDraw => ({ op: "set", points: minutes.map((m) => ({ t: at(m), v })) });
const update = (minute: number, v: number): LineDraw => ({ op: "update", point: { t: at(minute), v } });
const drawn = (minute: number, value: number, base: number): Datum => ({ time: toChartTime(at(minute)), value, base });

const ICHIMOKU: IndicatorConfig = {
  id: "ichi",
  spec: { kind: "ichimoku", conversion: 3, base: 5, spanB: 8, displacement: 6 },
  panel: "price",
  visible: true,
  style: { colors: ["ind-1"], width: 1 },
};
const LINES = ["conversion", "base", "spanA", "spanB", "lagging"] as const;
type Line = (typeof LINES)[number];
type Draws = Partial<Record<Line, LineDraw>>;
const SHIFTS: Record<Line, number> = { conversion: 0, base: 0, spanA: 5, spanB: 5, lagging: -5 };
const perLine = <T>(f: (line: Line) => T) => Object.fromEntries(LINES.map((line) => [line, f(line)])) as Record<Line, T>;
const inLineOrder = (draws: Draws): LineDraw[] => LINES.map((line) => draws[line] ?? { op: "none" });

const CONFIRMED = range(0, 19).map((m) => bar(m));
const CREATED: Draws = { conversion: set(range(0, 19), 1), base: set(range(0, 19), 1), spanA: set(range(5, 24), 1), spanB: set(range(5, 24), 1), lagging: set(range(0, 14), 1) };

const created = (gen: number, draws: Draws = CREATED): Exclude<FromWorker, { type: "fatal" }> => ({
  type: "created",
  chart: 1,
  results: [{ id: ICHIMOKU.id, gen, ok: true, lines: LINES.map((id) => ({ id, shift: SHIFTS[id] })), draws: inLineOrder(draws) }],
});
const tail = (gen: number, draws: Draws): Exclude<FromWorker, { type: "fatal" }> => ({
  type: "tail",
  chart: 1,
  results: [{ id: ICHIMOKU.id, gen, ok: true, draws: inLineOrder(draws) }],
});

function fixture(period: "1m" | "Q" | "Y" = "1m", configs: IndicatorConfig[] = [ICHIMOKU], panels: Panel[] = [], isIndex = false, isPercentScale?: () => boolean, microDeps: MicroFamilyDeps = {}, materialDeps: MaterialFeedDeps = {}) {
  expect(specLines(ICHIMOKU.spec)).toEqual(LINES);
  const series: FakeSeries[] = [];
  const active: FakeSeries[] = [];
  const theme = { tokens: TOKENS };
  const sent: ToWorker[] = [];
  const port: { listener?: PortListener } = {};
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    series.push(s);
    active.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: (s: FakeSeries) => active.splice(active.indexOf(s), 1),
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    { chart: chart as unknown as IChartApi, tokens: () => theme.tokens, isIndex: () => isIndex, period: () => period, requestFrame: () => {}, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw(), seriesKey: (p) => ({ symbol: "005930", venue: "krx", period: p }), ...(isPercentScale ? { isPercentScale } : {}) },
    (listener) => {
      port.listener = listener;
      return { chart: 1, post: (m) => sent.push(m), close: () => {} };
    },
    undefined,
    microDeps,
    undefined,
    materialDeps,
  );
  layer.setConfigs(configs, panels);
  const reply = (m: Exclude<FromWorker, { type: "fatal" }>) => port.listener?.message(structuredClone(m));
  const line = (id: Line) => series[LINES.indexOf(id)]!;
  return { layer, series, active, theme, line, sent, reply, breakWorker: () => port.listener?.broken("worker failed") };
}

interface Step {
  minute: number;
  kind: "live" | "confirmed";
  draws: Draws;
}

type Fixture = ReturnType<typeof fixture>;

function feedTails(steps: Step[], flushEach: boolean, beforeLastFlush: (f: Fixture) => void = () => {}, createdDraws: Draws = CREATED) {
  const f = fixture();
  let bars = CONFIRMED;
  f.layer.reset({ bars, current: null, nextBefore: null });
  f.reply(created(1, createdDraws));
  const setsBefore = perLine((id) => f.line(id).setDataCalls);
  for (const step of steps) {
    const b = bar(step.minute);
    if (step.kind === "confirmed") bars = [...bars, b];
    const h: History = { bars, current: step.kind === "live" ? b : null, nextBefore: null };
    f.layer.advance(h, b, step.kind);
    f.reply(tail(1, step.draws));
    if (flushEach) f.layer.flush();
  }
  beforeLastFlush(f);
  f.layer.flush();
  expect(f.sent.filter((m) => m.type === "create")).toHaveLength(1);
  return {
    ...f,
    data: () => perLine((id) => f.line(id).data),
    rejected: () => f.series.flatMap((s) => s.rejected),
    setsInFrame: () => perLine((id) => f.line(id).setDataCalls - setsBefore[id]),
  };
}

const lastOf = (s: FakeSeries) => s.data[s.data.length - 1];

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  consoleError.mockRestore();
});

test("선행스팬을 다시 놓은 프레임에 그 봉 확정과 다음 봉이 겹쳐도, 모든 선을 메시지마다 그린 것과 같게 그린다", () => {
  const regrid = set([...range(5, 19), ...range(21, 26)], 2);
  const steps: Step[] = [
    { minute: 21, kind: "live", draws: { conversion: update(21, 2), base: update(21, 2), spanA: regrid, spanB: regrid, lagging: update(15, 2) } },
    { minute: 21, kind: "confirmed", draws: { conversion: update(21, 3), base: update(21, 3), spanA: update(26, 3), spanB: update(26, 3), lagging: update(15, 3) } },
    { minute: 22, kind: "live", draws: { conversion: update(22, 4), base: update(22, 4), spanA: update(27, 4), spanB: update(27, 4), lagging: update(16, 4) } },
  ];
  const each = feedTails(steps, true);
  const once = feedTails(steps, false);

  expect(once.rejected()).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  expect(once.data()).toEqual(each.data());
  expect(perLine((id) => lastOf(once.line(id)))).toEqual({
    conversion: drawn(22, 4, close(22)),
    base: drawn(22, 4, close(22)),
    spanA: drawn(27, 4, 4),
    spanB: drawn(27, 4, 4),
    lagging: drawn(16, 4, close(16)),
  });
  const { conversion, base, lagging } = once.setsInFrame();
  expect({ conversion, base, lagging }).toEqual({ conversion: 0, base: 0, lagging: 0 });
});

test.each<[string, Step[]]>([
  [
    "보통 봉의 update 뒤에 다시 놓기가 온다",
    [
      { minute: 20, kind: "live", draws: { spanA: update(25, 2) } },
      { minute: 20, kind: "confirmed", draws: { spanA: update(25, 3) } },
      { minute: 22, kind: "live", draws: { spanA: set([...range(5, 20), ...range(22, 27)], 4) } },
      { minute: 22, kind: "confirmed", draws: { spanA: update(27, 5) } },
      { minute: 23, kind: "live", draws: { spanA: update(28, 6) } },
    ],
  ],
  [
    "한 프레임에 다시 놓기가 두 번 온다",
    [
      { minute: 21, kind: "live", draws: { spanA: set([...range(5, 19), ...range(21, 26)], 2) } },
      { minute: 21, kind: "confirmed", draws: { spanA: update(26, 3) } },
      { minute: 23, kind: "live", draws: { spanA: set([...range(5, 19), 21, ...range(23, 28)], 4) } },
      { minute: 23, kind: "confirmed", draws: { spanA: update(28, 5) } },
      { minute: 24, kind: "live", draws: { spanA: update(29, 6) } },
    ],
  ],
])("한 프레임에 쌓인 그리기는 메시지마다 그린 것과 같다: %s", (_, steps) => {
  const each = feedTails(steps, true);
  const once = feedTails(steps, false);
  expect(once.rejected()).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  expect(once.data()).toEqual(each.data());
  const last = steps[steps.length - 1]!.draws.spanA as Extract<LineDraw, { op: "update" }>;
  expect(lastOf(once.line("spanA"))).toEqual({ time: toChartTime(last.point.t), value: last.point.v, base: last.point.v });
});

test.each([true, false])("가격 패널 선은 기준값만 든 점을 첫 실제 점 앞에 주 봉마다 하나씩만 두고, 실제 점의 기준값은 그 시각의 주 봉 종가다 (메시지마다 그리기: %s)", (flushEach) => {
  const warmup: Draws = { conversion: set(range(2, 19), 1), base: set([], 1), spanA: set(range(12, 24), 1), spanB: set(range(15, 24), 1), lagging: set([], 1) };
  const regrid = (from: number) => set([...range(from, 20), ...range(22, 27)], 4);
  const steps: Step[] = [
    { minute: 20, kind: "live", draws: { conversion: update(20, 2), base: update(20, 2), spanA: update(25, 2), spanB: update(25, 2) } },
    { minute: 20, kind: "confirmed", draws: { conversion: update(20, 3), base: update(20, 3), spanA: update(25, 3), spanB: update(25, 3), lagging: set(range(0, 15), 3) } },
    { minute: 22, kind: "live", draws: { conversion: update(22, 4), base: update(22, 4), spanA: regrid(12), spanB: regrid(15), lagging: update(16, 4) } },
    { minute: 22, kind: "confirmed", draws: { conversion: update(22, 4), base: update(22, 4), spanA: update(27, 4), spanB: update(27, 4), lagging: update(16, 4) } },
    { minute: 23, kind: "live", draws: { conversion: update(23, 5), spanA: update(28, 5), spanB: update(28, 5), lagging: update(17, 5) } },
  ];
  const f = feedTails(steps, flushEach, undefined, warmup);
  const mains = [...CONFIRMED, bar(20), bar(22), bar(23)];
  const closeAt = new Map<number, number>(mains.map((b) => [toChartTime(b.t), b.c]));

  expect(f.line("lagging").sets[0]).toEqual([]);
  expect(f.line("base").data[0]).toEqual({ time: toChartTime(at(0)), base: close(0) });
  for (const id of LINES) {
    const sets = f.line(id).sets.filter((rows) => rows.length > 0);
    expect(sets.length).toBeGreaterThan(0);
    for (const rows of sets) {
      const first = rows.findIndex((r) => r.value !== undefined);
      const warm = rows.slice(0, first);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(rows.slice(first).every((r) => r.value !== undefined)).toBe(true);
      expect(warm.map((r) => r.time)).toEqual(CONFIRMED.map((b) => toChartTime(b.t)).filter((t) => t < rows[first]!.time));
      expect(warm.map((r) => r.base)).toEqual(warm.map((r) => closeAt.get(r.time)));
    }
    const real = f.line(id).data.filter((r) => r.value !== undefined);
    expect(real.map((r) => r.base)).toEqual(real.map((r) => closeAt.get(r.time) ?? r.value));
  }
  expect(lastOf(f.line("spanA"))).toEqual(drawn(28, 5, 5));
  expect(f.line("spanA").data.find((r) => r.time === toChartTime(at(23)))?.base).toBe(close(23));
});

type Order = "응답 뒤 그리기" | "그리기 뒤 응답" | "한 프레임에 모두";

test.each<Order>(["응답 뒤 그리기", "그리기 뒤 응답", "한 프레임에 모두"])("같은 봉의 체결과 확정으로 종가가 바뀌어도, 모든 가격 패널 선의 기준값은 그 시각 주 봉의 지금 종가다 (%s)", (order) => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const ticks: { kind: "live" | "confirmed"; c: number }[] = [
    { kind: "live", c: 120 },
    { kind: "live", c: 150 },
    { kind: "live", c: 150 },
    { kind: "confirmed", c: 140 },
  ];
  ticks.forEach(({ kind, c }, i) => {
    const b = bar(20, c);
    const h: History = kind === "live" ? { bars: CONFIRMED, current: b, nextBefore: null } : { bars: [...CONFIRMED, b], current: null, nextBefore: null };
    f.layer.advance(h, b, kind);
    if (order === "그리기 뒤 응답") f.layer.flush();
    f.reply(tail(1, { conversion: update(20, i), base: update(20, i), spanA: update(25, i), spanB: update(25, i), lagging: update(15, i) }));
    if (order !== "한 프레임에 모두") f.layer.flush();
  });
  f.layer.flush();
  const closeAt = new Map<number, number>([...CONFIRMED, bar(20, 140)].map((b) => [toChartTime(b.t), b.c]));
  const current = toChartTime(at(20));

  expect(f.series.flatMap((s) => s.rejected)).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  for (const id of LINES) {
    const rows = f.line(id).data;
    expect(rows.map((r) => r.base)).toEqual(rows.map((r) => closeAt.get(r.time) ?? r.value));
  }
  expect(f.line("spanA").setDataCalls).toBe(1);
  expect(f.line("spanB").setDataCalls).toBe(1);
  expect(LINES.filter((id) => f.line(id).data.some((r) => r.time === current))).toEqual(["conversion", "base", "spanA", "spanB"]);
});

test("한 선의 update가 실패해도 같은 프레임의 다른 선은 그리고, 실패한 선만 점 사본으로 다시 맞춘다", () => {
  const steps: Step[] = [{ minute: 20, kind: "live", draws: { conversion: update(20, 2), base: update(20, 2), spanA: update(25, 2), spanB: update(25, 2), lagging: update(15, 2) } }];
  const each = feedTails(steps, true);
  const once = feedTails(steps, false, (f) => {
    f.line("conversion").failNextUpdate = true;
  });

  expect(once.data()).toEqual(each.data());
  const plain = each.setsInFrame();
  expect(once.setsInFrame()).toEqual({ ...plain, conversion: plain.conversion + 1 });
  expect(consoleError).toHaveBeenCalledTimes(1);
});

test("늦게 온 옛 세대의 created·tail 응답은 새 세대의 선을 바꾸지 않는다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  const live = bar(20);
  f.layer.advance({ bars: CONFIRMED, current: live, nextBefore: null }, live, "live");
  f.layer.clear();
  const later = range(100, 119).map((m) => bar(m, 105));
  f.layer.reset({ bars: later, current: null, nextBefore: null });
  f.reply(created(2, { conversion: set(range(100, 119), 7), base: set(range(100, 119), 7), spanA: set(range(105, 124), 7), spanB: set(range(105, 124), 7), lagging: set(range(100, 114), 7) }));
  f.layer.flush();
  const before = f.series.map((s) => s.data);

  f.reply(created(1));
  f.reply(tail(1, { conversion: update(20, 9), base: update(20, 9), spanA: update(25, 9), spanB: update(25, 9), lagging: update(15, 9) }));
  f.layer.flush();

  expect(f.series.map((s) => s.data)).toEqual(before);
  expect(f.layer.rows(at(110))[0]?.values.map((v) => v.text)).not.toContain("—");
});

test("마지막 확정 봉과 같은 시각의 봉이 오면 preview가 아니라 지표를 다시 만든다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const replaced = bar(19, 102);
  f.layer.advance({ bars: [...CONFIRMED.slice(0, -1), replaced], current: null, nextBefore: null }, replaced, "live");

  const last = f.sent[f.sent.length - 1];
  expect(last?.type).toBe("create");
  f.reply(created(last?.type === "create" ? last.gen : -1));
  expect(f.layer.rows(replaced.t)[0]?.state).toBe("ok");
});


test("재무값은 WASM 계산 없이 API bucket에 그리고 누락·겹침·미공시를 연결하지 않는다", () => {
  const f = fixture("Q");
  const color = normalizeHex("#a3e635");
  if (!color) throw new Error("시험 색상이 올바르지 않습니다");
  const config: IndicatorConfig = { id: "financial", spec: { kind: "debt_ratio" }, panel: "p", visible: true, style: { colors: [color], width: 5 } };
  f.layer.setConfigs([config], [{ id: "p", stretch: 0.25 }]);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  const bucket = (month: number) => Date.UTC(2024, month, 1) / 1000 - 32400;
  const point = (month: number, value: number | null): FinancialPoint => ({ businessYear: 2024, reportCode: "11013", status: value === null ? "unpublished" : "available", reason: null, value, reportedValue: null, period: { kind: "instant", date: "2024-03-31" }, priceBucket: bucket(month), basis: "CFS", currency: "KRW", inputs: [] });
  const page: FinancialsPage = { symbol: "005930", period: "Q", status: "partial_failure", reason: null, failure: null, corpCode: null, fiscalMonth: 3, shareClass: null, shareClassReason: null, lastCheckedAt: null, lastAttemptAt: null, disclosureFailure: null, refreshVersion: 0, disclosureVersion: 0, latestCorrections: true, progress: { total: 4, completed: 3, failed: 1, pending: 0 }, series: [{ metric: "debt_ratio", points: [point(0, -10), point(3, null), point(6, 0), point(9, 20), point(12, null)] }] };
  f.layer.setFinancials(page);
  const line = f.series.at(-1)!;
  expect(line.data).toEqual([{ time: toChartTime(bucket(0)), value: -10, base: -10, connect: false }, { time: toChartTime(bucket(6)), value: 0, base: 0, connect: false }, { time: toChartTime(bucket(9)), value: 20, base: 20, connect: true }]);
  expect(f.sent.filter((m) => m.type === "create")).toHaveLength(0);
  expect(f.layer.rows(bucket(6))[0]).toMatchObject({ name: "부채비율 · 3월 결산", color: "#A3E635", values: [{ text: "0 %" }] });
  f.layer.setFinancials({ ...page, series: [{ metric: "debt_ratio", points: [{ ...point(0, null), reason: "period_overlap", reportedValue: 500 }] }] });
  expect(line.data).toEqual([]);
  f.layer.setFinancials(null);
  expect(line.data).toEqual([]);
});

const VOLUME: IndicatorConfig = { id: "volume", spec: { kind: "volume", maPeriod: null }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } };
const VOLUME_PANELS: Panel[] = [{ id: "p", stretch: 0.25 }];
const VOLUME_COLORS = { up: "rgba(248, 75, 84, 0.38)", down: "rgba(54, 137, 247, 0.38)" };
const volumeRows = (bars: Bar[], colors = VOLUME_COLORS): Datum[] => bars.map(b => ({ time: toChartTime(b.t), value: b.v, color: b.c >= b.o ? colors.up : colors.down }));
const history = (bars: Bar[], current: Bar | null = null): History => ({ bars, current, nextBefore: null });

function workerVolume(gen: number, value: number): Exclude<FromWorker, { type: "fatal" }> {
  return { type: "created", chart: 1, results: [{ id: VOLUME.id, gen, ok: true, lines: [{ id: "volume", shift: 0 }, { id: "ma", shift: 0 }], draws: [set([0, 1], value), set([1], value / 2)] }] };
}

function latestCreate(f: Fixture): Extract<ToWorker, { type: "create" }> {
  const message = f.sent.findLast(m => m.type === "create");
  if (!message || message.type !== "create") throw new Error("worker 생성 요청이 없습니다");
  return message;
}

test.each([null, bar(1, 90), bar(2, 100)])("기본 거래량은 worker 응답 없이 초기 이력과 중복 없는 현재 봉을 그리고 과거 prepend를 반영한다 (%j)", current => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  const bars = [{ ...bar(0, 90), v: 0 }, { ...bar(1, 100), v: 1500 }];
  const shown = current && current.t > bars[1]!.t ? [...bars, current] : bars;
  f.layer.reset(history(bars, current));
  expect(f.active[0]?.data).toEqual(volumeRows(shown));
  expect(f.layer.rows(bars[0]!.t)[0]).toMatchObject({ state: "ok", values: [{ text: "0" }] });
  expect(f.active[0]?.scaleOptions).toContainEqual({ mode: 0, scaleMargins: { top: 0.12, bottom: 0 } });
  const older = { ...bar(-1, 105), v: 3000 };
  f.layer.reset(history([older, ...bars], current));
  expect(f.active[0]?.data).toEqual(volumeRows([older, ...shown]));
  expect(f.sent.filter(m => m.type === "create" || m.type === "bar")).toEqual([]);
});

test("기본 거래량은 빈 이력 뒤 현재 봉, 같은 종가의 거래량 변경, 확정과 다음 봉을 프레임에 반영한다", () => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  f.layer.reset(history([]));
  expect(f.active[0]?.data).toEqual([]);
  expect(f.layer.rows(null)[0]?.state).toBe("ok");
  const first = { ...bar(0, 110), v: 100 };
  f.layer.advance(history([], first), first, "live");
  expect(f.layer.rows(first.t)[0]).toMatchObject({ state: "ok", values: [{ text: "100" }] });
  expect(f.active[0]?.data).toEqual([]);
  f.layer.flush();
  expect(f.active[0]?.data).toEqual(volumeRows([first]));
  const more = { ...first, v: 250 };
  f.layer.advance(history([], more), more, "live");
  expect(f.layer.rows(more.t)[0]).toMatchObject({ values: [{ text: "250" }] });
  expect(f.active[0]?.data).toEqual(volumeRows([first]));
  f.layer.flush();
  expect(f.active[0]?.data).toEqual(volumeRows([more]));
  const confirmed = { ...more, c: 90, v: 500 };
  f.layer.advance(history([confirmed]), confirmed, "confirmed");
  f.layer.flush();
  expect(f.active[0]?.data).toEqual(volumeRows([confirmed]));
  const next = { ...bar(1, 100), v: 0 };
  f.layer.advance(history([confirmed], next), next, "live");
  f.layer.flush();
  expect(f.active[0]?.data).toEqual(volumeRows([confirmed, next]));
  const correction = { ...next, c: 80, v: 600 };
  f.layer.advance(history([confirmed, correction]), correction, "confirmed");
  const revised = { ...correction, v: 800 };
  f.layer.advance(history([confirmed, revised]), revised, "live");
  expect(f.active[0]?.data).toEqual(volumeRows([confirmed, revised]));
  expect(f.active[0]?.rejected).toEqual([]);
  expect(f.sent.filter(m => m.type === "create" || m.type === "bar")).toEqual([]);
});

test("기본 거래량은 같은 시각의 여러 체결과 rollover를 flush에서 두 최종 값으로 묶는다", () => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  const bars = [bar(0)];
  f.layer.reset(history(bars));
  const series = f.active[0]!;
  const updates = vi.spyOn(series, "update");
  const first = { ...bar(1, 110), v: 100 };
  const more = { ...first, v: 250 };
  const confirmed = { ...more, c: 90, v: 500 };
  const next = { ...bar(2, 100), v: 0 };
  const latest = { ...next, v: 600 };
  f.layer.advance(history(bars, first), first, "live");
  f.layer.advance(history(bars, more), more, "live");
  f.layer.advance(history([...bars, confirmed]), confirmed, "confirmed");
  f.layer.advance(history([...bars, confirmed], next), next, "live");
  f.layer.advance(history([...bars, confirmed], latest), latest, "live");
  expect(f.layer.rows(confirmed.t)[0]).toMatchObject({ state: "ok", values: [{ text: "500" }] });
  expect(f.layer.rows(latest.t)[0]).toMatchObject({ state: "ok", values: [{ text: "600" }] });
  expect(series.data).toEqual(volumeRows(bars));
  expect(updates).not.toHaveBeenCalled();
  f.layer.flush();
  expect(updates.mock.calls).toEqual(volumeRows([confirmed, latest]).map(point => [point]));
  expect(series.data).toEqual(volumeRows([...bars, confirmed, latest]));
  f.layer.flush();
  expect(updates).toHaveBeenCalledTimes(2);
  expect(series.rejected).toEqual([]);
  expect(f.sent.filter(m => m.type === "create" || m.type === "bar")).toEqual([]);
});

test("기본 거래량은 숨긴 동안 비우고 다시 표시할 때 최신 이력으로 복원하며 테마와 패널 순서를 따른다", () => {
  const second: IndicatorConfig = { ...VOLUME, id: "second", panel: "q" };
  const panels: Panel[] = [...VOLUME_PANELS, { id: "q", stretch: 0.5 }];
  const f = fixture("1m", [VOLUME, second], panels);
  const bars = [bar(0, 80), bar(1, 100)];
  f.layer.reset(history(bars));
  f.layer.setConfigs([{ ...VOLUME, visible: false }, second], panels);
  expect(f.active[0]?.data).toEqual([]);
  expect(f.layer.rows(at(1))[0]).toMatchObject({ state: "hidden", values: [] });
  const live = { ...bar(2, 105), v: 2000 };
  f.layer.advance(history(bars, live), live, "live");
  expect(f.active[0]?.data).toEqual([]);
  f.layer.setConfigs([VOLUME, second], panels);
  expect(f.active.map(s => s.data)).toEqual([volumeRows([...bars, live]), volumeRows(bars)]);
  f.layer.flush();
  expect(f.active.map(s => s.data)).toEqual([volumeRows([...bars, live]), volumeRows([...bars, live])]);
  f.theme.tokens = { ...TOKENS, candleUp: "#102030", candleDown: "#405060" };
  const recolored = { up: "rgba(16, 32, 48, 0.38)", down: "rgba(64, 80, 96, 0.38)" };
  f.layer.setTheme();
  expect(f.active.map(s => s.data)).toEqual([volumeRows([...bars, live], recolored), volumeRows([...bars, live], recolored)]);
  f.layer.setConfigs([second, VOLUME], [panels[1]!, panels[0]!]);
  expect(f.layer.rows(live.t).map(row => ({ id: row.id, panel: row.panel?.index }))).toEqual([{ id: "second", panel: 0 }, { id: "volume", panel: 1 }]);
  expect(f.active.map(s => s.data)).toEqual([volumeRows([...bars, live], recolored), volumeRows([...bars, live], recolored)]);
  expect(f.active.every(s => s.options.some(o => "visible" in o && o.visible === true))).toBe(true);
});

test("범례에서 잰 위 여백은 한 패널의 모든 축에 같이 들어가고 거래량이 쓰는 축만 바닥 여백이 0이다", () => {
  const volume: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 20 } };
  const rsi: IndicatorConfig = { ...RSI, panel: "p" };
  const f = fixture("1m", [volume, rsi], VOLUME_PANELS);
  const margins = () => f.active.map((s) => s.scaleOptions.at(-1));
  f.layer.setPanelTopMargins(new Map([["p", 0.24]]));
  expect(margins()).toEqual([
    { scaleMargins: { top: 0.24, bottom: 0 } },
    { scaleMargins: { top: 0.24, bottom: 0 } },
    { scaleMargins: { top: 0.24, bottom: 0.08 } },
  ]);

  f.layer.setConfigs([volume, { ...rsi, spec: { kind: "rsi", period: 9, signal: null } }], VOLUME_PANELS);
  expect(margins().at(-1)).toEqual({ scaleMargins: { top: 0.24, bottom: 0.08 } });
  f.layer.setConfigs([volume, { ...rsi, spec: { kind: "rsi", period: 9, signal: 3 } }], VOLUME_PANELS);
  expect(f.active.at(-1)!.scaleOptions).toEqual([{ mode: 0, scaleMargins: { top: 0.24, bottom: 0.08 } }]);
});

test("잰 범례가 없으면 지표 패널 축 여백을 건드리지 않는다", () => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  const before = f.active[0]!.scaleOptions.length;
  f.layer.setPanelTopMargins(new Map());
  expect(f.active[0]!.scaleOptions).toHaveLength(before);
});

const optionOf = (s: FakeSeries, key: string): unknown => s.options.findLast((o) => key in o)?.[key as keyof object];

test("가격 패널에 겹친 거래량은 0번 pane의 자기 축 아래 20%에 막대를 봉 뒤로 그리고 이동평균선도 그 축을 쓴다", () => {
  const over: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 20 }, panel: "price" };
  const f = fixture("1m", [over], []);
  f.layer.reset(history([bar(0), bar(1)]));
  f.reply(workerVolume(1, 500));
  const [bars, ma] = f.active;
  expect([bars?.pane, ma?.pane]).toEqual([0, 0]);
  expect(optionOf(bars!, "priceScaleId")).toBe("volume:volume");
  expect(optionOf(ma!, "priceScaleId")).toBe("volume:volume");
  expect(bars!.scaleOptions.at(-1)).toMatchObject({ scaleMargins: { top: 0.8, bottom: 0 } });
  expect([bars?.order, ma?.order]).toEqual([0, undefined]);
  expect([optionOf(bars!, "lastValueVisible"), optionOf(ma!, "lastValueVisible")]).toEqual([false, false]);
  expect(ma!.data).toEqual([drawn(1, 250, 250)]);
  expect(f.layer.rows(at(1))[0]).toMatchObject({ id: "volume", panel: null, values: [{ text: "500" }, { text: "250" }] });
});

test("가격 패널에 겹친 거래량은 overlayHeight 초기값과 변경값을 시리즈 재생성 없이 축 여백에 바로 반영한다", () => {
  const plain: IndicatorConfig = { ...VOLUME, panel: "price", style: { ...VOLUME.style, overlayHeight: 0.35 } };
  const plainFix = fixture("1m", [plain], []);
  plainFix.layer.reset(history([bar(0), bar(1)]));
  const plainSeries = plainFix.active[0]!;
  const plainSeriesCount = plainFix.series.length;
  expect(plainSeries.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.65, bottom: 0 } });

  plainFix.layer.setConfigs([{ ...plain, style: { ...plain.style, overlayHeight: 0.45 } }], []);
  expect(plainFix.series).toHaveLength(plainSeriesCount);
  expect(plainFix.active[0]).toBe(plainSeries);
  expect(plainSeries.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.55, bottom: 0 } });

  const withMa: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 20 }, panel: "price", style: { ...VOLUME.style, overlayHeight: 0.3 } };
  const maFix = fixture("1m", [withMa], []);
  maFix.layer.reset(history([bar(0), bar(1)]));
  maFix.reply(workerVolume(1, 500));
  const [bars, ma] = maFix.active;
  const maSeriesCount = maFix.series.length;
  expect(bars!.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.7, bottom: 0 } });
  expect(ma!.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.7, bottom: 0 } });

  maFix.layer.setConfigs([{ ...withMa, style: { ...withMa.style, overlayHeight: 0.15 } }], []);
  expect(maFix.series).toHaveLength(maSeriesCount);
  expect(maFix.active).toEqual([bars, ma]);
  expect(bars!.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.85, bottom: 0 } });
  expect(ma!.scaleOptions.at(-1)).toEqual({ mode: 0, scaleMargins: { top: 0.85, bottom: 0 } });
});

test("거래량 막대의 알파는 barOpacity이고 별도 패널과 겹침, 테마 변경에 함께 따른다", () => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  const bars = [bar(0, 80), bar(1, 100)];
  f.layer.reset(history(bars));
  expect(f.active[0]!.data).toEqual(volumeRows(bars));
  const paler = { ...VOLUME, style: { ...VOLUME.style, barOpacity: 0.8 } };
  f.layer.setConfigs([paler], VOLUME_PANELS);
  const strong = { up: "rgba(248, 75, 84, 0.8)", down: "rgba(54, 137, 247, 0.8)" };
  expect(f.active).toHaveLength(1);
  expect(f.active[0]!.data).toEqual(volumeRows(bars, strong));
  f.layer.setConfigs([{ ...paler, panel: "price" }], []);
  expect(f.active).toHaveLength(1);
  expect(f.active[0]!.pane).toBe(0);
  expect(f.active[0]!.data).toEqual(volumeRows(bars, strong));
  f.theme.tokens = { ...TOKENS, candleUp: "#102030", candleDown: "#405060" };
  f.layer.setTheme();
  expect(f.active[0]!.data).toEqual(volumeRows(bars, { up: "rgba(16, 32, 48, 0.8)", down: "rgba(64, 80, 96, 0.8)" }));
});

test("거래량 MA를 끄면 이전 worker 엔진을 버리고 늦은 응답이 기본 거래량과 새 종목을 덮지 못한다", () => {
  const ma: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 5 } };
  const f = fixture("1m", [ma], VOLUME_PANELS);
  const bars = [bar(0, 80), bar(1, 105)];
  f.layer.reset(history(bars));
  const old = latestCreate(f);
  expect(old.engines).toEqual([{ id: VOLUME.id, spec: JSON.stringify(ma.spec) }]);
  expect(f.active.map(s => s.data)).toEqual([[], []]);
  f.reply(workerVolume(old.gen, 9000));
  expect(f.active[0]?.data.map(d => d.value)).toEqual([9000, 9000]);
  expect(f.active[1]?.data.map(d => d.value)).toEqual([4500]);
  f.layer.setConfigs([VOLUME], VOLUME_PANELS);
  expect(f.active.map(s => s.data)).toEqual([volumeRows(bars)]);
  expect(f.sent).toContainEqual({ type: "drop", chart: 1, ids: [VOLUME.id] });
  f.reply(workerVolume(old.gen, 99999));
  f.reply({ type: "tail", chart: 1, results: [{ id: VOLUME.id, gen: old.gen, ok: true, draws: [update(2, 99999)] }] });
  f.layer.flush();
  expect(f.active.map(s => s.data)).toEqual([volumeRows(bars)]);
  f.layer.clear();
  expect(f.active[0]?.data).toEqual([]);
  const other = [bar(100, 90), bar(101, 110)];
  f.layer.reset(history(other));
  f.reply(workerVolume(old.gen, 99999));
  f.layer.flush();
  expect(f.active[0]?.data).toEqual(volumeRows(other));
  expect(f.layer.rows(at(100))[0]?.state).toBe("ok");
});

test("기본 거래량에 MA를 켜면 worker 결과를 기다리고 다시 끄면 최신 봉을 동기로 복원한다", () => {
  const f = fixture("1m", [VOLUME], VOLUME_PANELS);
  const bars = [bar(0), bar(1)];
  f.layer.reset(history(bars));
  const ma: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 5 } };
  f.layer.setConfigs([ma], VOLUME_PANELS);
  const request = latestCreate(f);
  expect(f.active.map(s => s.data)).toEqual([[], []]);
  expect(f.layer.rows(at(1))[0]?.state).toBe("pending");
  f.reply(workerVolume(request.gen, 1200));
  expect(f.layer.rows(at(1))[0]?.state).toBe("ok");
  expect(f.active.map(s => s.data.map(d => d.value))).toEqual([[1200, 1200], [600]]);
  const current = { ...bar(2), v: 3000 };
  f.layer.advance(history(bars, current), current, "live");
  expect(f.sent.at(-1)).toMatchObject({ type: "bar", kind: "preview", bar: [current.t, current.o, current.h, current.l, current.c, current.v, ((current.h + current.l + current.c) / 3) * current.v] });
  f.layer.setConfigs([VOLUME], VOLUME_PANELS);
  expect(f.active.map(s => s.data)).toEqual([volumeRows([...bars, current])]);
  f.reply({ type: "tail", chart: 1, results: [{ id: VOLUME.id, gen: request.gen, ok: false, error: "calc", message: "late failure" }] });
  expect(f.layer.rows(current.t)[0]?.state).toBe("ok");
  expect(f.active[0]?.data).toEqual(volumeRows([...bars, current]));
});

test.each([true, false])("worker가 고장 나도 기본 거래량의 초기·실시간·설정 전환은 보이고 다른 지표의 실패는 남는다 (초기 고장 %s)", beforeReset => {
  const f = fixture("1m", [VOLUME, ICHIMOKU], VOLUME_PANELS);
  if (beforeReset) f.breakWorker();
  const bars = [bar(0, 90), bar(1, 100)];
  f.layer.reset(history(bars));
  if (!beforeReset) f.breakWorker();
  expect(f.layer.rows(at(1)).map(row => row.state)).toEqual(["ok", "calc"]);
  expect(f.active.at(-1)?.data).toEqual(volumeRows(bars));
  const current = { ...bar(2, 110), v: 4000 };
  f.layer.advance(history(bars, current), current, "live");
  expect(f.layer.rows(current.t).map(row => row.state)).toEqual(["ok", "calc"]);
  f.layer.flush();
  expect(f.active.at(-1)?.data).toEqual(volumeRows([...bars, current]));
  const ma: IndicatorConfig = { ...VOLUME, spec: { kind: "volume", maPeriod: 5 } };
  f.layer.setConfigs([ma, ICHIMOKU], VOLUME_PANELS);
  expect(f.layer.rows(current.t).map(row => row.state)).toEqual(["calc", "calc"]);
  f.layer.setConfigs([VOLUME, ICHIMOKU], VOLUME_PANELS);
  expect(f.layer.rows(current.t).map(row => row.state)).toEqual(["ok", "calc"]);
  expect(f.active.at(-1)?.data).toEqual(volumeRows([...bars, current]));
});

const OLDER = range(-10, -1).map((m) => bar(m));
const EXTENDED: Draws = { conversion: set(range(-10, 19), 2), base: set(range(-10, 19), 2), spanA: set(range(-5, 24), 2), spanB: set(range(-5, 24), 2), lagging: set(range(-10, 14), 2) };
const realPoints = (f: Fixture) => perLine((id) => f.line(id).data.filter((r) => r.value !== undefined).map((r) => ({ time: r.time, value: r.value })));
const expectedPoints = (draws: Draws) => perLine((id) => {
  const d = draws[id];
  return d?.op === "set" ? d.points.map((p) => ({ time: toChartTime(p.t), value: p.v })) : [];
});

const HIDDEN_MA: IndicatorConfig = { id: "hiddenMa", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: false, style: { colors: ["ind-2"], width: 1 } };

const RSI: IndicatorConfig = { id: "rsi", spec: { kind: "rsi", period: 5, signal: null }, panel: "r", visible: true, style: { colors: ["ind-3"], width: 1 } };

function prependedAfterFirstDraw() {
  const f = fixture("1m", [ICHIMOKU, HIDDEN_MA, RSI, VOLUME], [{ id: "r", stretch: 0.25 }, ...VOLUME_PANELS]);
  f.layer.reset(history(CONFIRMED));
  f.reply(created(1));
  f.reply({ type: "created", chart: 1, results: [{ id: RSI.id, gen: 1, ok: true, lines: [{ id: "rsi", shift: 0 }], draws: [set(range(5, 19), 50)] }] });
  f.layer.flush();
  const pointsBefore = realPoints(f);
  const rsiLine = f.series[LINES.length + 2]!;
  const rsiBefore = rsiLine.data;
  const allSetsBefore = f.series.map((s) => s.setDataCalls);
  const legendBefore = f.layer.rows(at(10))[0];
  f.layer.prepend(history([...OLDER, ...CONFIRMED]));
  const drawnAfterPrepend = perLine((id) => f.line(id).data);
  const setsAfterPrepend = perLine((id) => f.line(id).setDataCalls);
  const emptySetsInPrepend = f.series.flatMap((s, i) => s.sets.slice(allSetsBefore[i])).filter((rows) => rows.length === 0).length;
  return { ...f, pointsBefore, rsiLine, rsiBefore, drawnAfterPrepend, emptySetsInPrepend, hiddenLine: f.series[LINES.length + 1]!, volumeLine: f.series.at(-1)!, legendBefore, request: latestCreate(f), setsSincePrepend: () => perLine((id) => f.line(id).setDataCalls - setsAfterPrepend[id]) };
}

test("과거 페이지를 붙이는 동안 워커 지표의 선과 범례 값은 직전 그대로이고, 새 세대 응답이 오면 선마다 한 번에 바꾼다", () => {
  const f = prependedAfterFirstDraw();

  expect(realPoints(f)).toEqual(f.pointsBefore);
  expect(perLine((id) => f.line(id).data[0])).toEqual(perLine(() => ({ time: toChartTime(OLDER[0]!.t), base: OLDER[0]!.c })));
  expect(f.emptySetsInPrepend).toBe(0);
  expect(f.rsiBefore.map((r) => r.value)).toEqual(range(5, 19).map(() => 50));
  expect(f.rsiLine.data).toEqual(f.rsiBefore);
  expect(f.layer.rows(at(10)).find((row) => row.id === RSI.id)).toMatchObject({ state: "ok", values: [{ text: "50.00" }] });
  expect(f.hiddenLine.data).toEqual([]);
  expect(f.layer.rows(at(10))[1]).toMatchObject({ id: HIDDEN_MA.id, state: "hidden", values: [] });
  expect(f.legendBefore).toMatchObject({ state: "ok" });
  expect(f.legendBefore?.values.map((v) => v.text)).not.toContain("—");
  expect(f.layer.rows(at(10))[0]).toEqual(f.legendBefore);
  expect(f.sent.filter((m) => m.type === "create").map((m) => m.type === "create" && m.gen)).toEqual([1, f.request.gen]);
  expect(f.request.gen).toBeGreaterThan(1);
  expect(Array.from(f.request.cols.t)).toEqual([...OLDER, ...CONFIRMED].map((b) => b.t));
  expect(f.request.engines).toEqual([ICHIMOKU, RSI].map((c) => ({ id: c.id, spec: JSON.stringify(c.spec) })));
  expect(f.volumeLine.data).toEqual(volumeRows([...OLDER, ...CONFIRMED]));

  f.reply(created(1, { conversion: set(range(0, 19), 9), base: set(range(0, 19), 9), spanA: set(range(5, 24), 9), spanB: set(range(5, 24), 9), lagging: set(range(0, 14), 9) }));
  f.reply(tail(1, { conversion: update(20, 9), base: update(20, 9), spanA: update(25, 9), spanB: update(25, 9), lagging: update(15, 9) }));
  f.layer.flush();
  expect(perLine((id) => f.line(id).data)).toEqual(f.drawnAfterPrepend);
  expect(f.layer.rows(at(10))[0]).toEqual(f.legendBefore);

  f.reply(created(f.request.gen, EXTENDED));
  f.layer.flush();
  expect(f.setsSincePrepend()).toEqual(perLine(() => 1));
  expect(realPoints(f)).toEqual(expectedPoints(EXTENDED));
  expect(f.layer.rows(at(-5))[0]).toMatchObject({ state: "ok" });
  expect(f.layer.rows(at(-5))[0]?.values.map((v) => v.text)).not.toContain("—");
});

test("과거 페이지를 붙인 뒤 새 세대가 실패하면 오류로 바꾸고 선을 비운다", () => {
  const f = prependedAfterFirstDraw();
  f.reply({ type: "created", chart: 1, results: [{ id: ICHIMOKU.id, gen: f.request.gen, ok: false, error: "calc", message: "failed" }] });

  expect(f.layer.rows(at(10))[0]).toMatchObject({ state: "calc", values: [] });
  expect(perLine((id) => f.line(id).data)).toEqual(perLine(() => []));
  expect(f.volumeLine.data).toEqual(volumeRows([...OLDER, ...CONFIRMED]));
});

test("과거 페이지를 붙인 뒤 종목을 바꾸면 다른 종목의 응답이 올 때까지 지표 선을 비운다", () => {
  const f = prependedAfterFirstDraw();
  f.layer.clear();
  expect(perLine((id) => f.line(id).data)).toEqual(perLine(() => []));
  const other = range(100, 119).map((m) => bar(m, 105));
  f.layer.reset(history(other));

  expect(perLine((id) => f.line(id).data)).toEqual(perLine(() => []));
  expect(f.layer.rows(at(110))[0]?.state).toBe("pending");
  f.reply(created(f.request.gen, EXTENDED));
  expect(perLine((id) => f.line(id).data)).toEqual(perLine(() => []));
  expect(f.volumeLine.data).toEqual(volumeRows(other));
});

test("그리지 않은 실시간 갱신이 남은 채 과거 페이지를 붙여도, 다음 프레임은 거부되는 갱신 없이 그 점들을 그대로 보인다", () => {
  const f = fixture();
  f.layer.reset(history(CONFIRMED));
  f.reply(created(1));
  f.layer.flush();
  const live = bar(21);
  const previous = bar(20);
  const confirmed = [...CONFIRMED, previous];
  f.layer.advance(history(confirmed), previous, "confirmed");
  f.reply(tail(1, { conversion: update(20, 7) }));
  f.layer.advance(history(confirmed, live), live, "live");
  f.reply(tail(1, { conversion: update(21, 8) }));
  expect(f.sent.filter((m) => m.type === "create")).toHaveLength(1);

  f.layer.prepend(history([...OLDER, ...confirmed], live));
  f.layer.flush();

  expect(f.series.flatMap((s) => s.rejected)).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  expect(f.line("conversion").data.slice(-2)).toEqual([drawn(20, 7, close(20)), drawn(21, 8, close(21))]);
});

test("가격 범례 원천은 주 봉 밖의 이동된 시각과 결측값을 실제 rows 표시와 같은 슬롯으로 담는다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  expect(f.layer.priceLegendValues()).toEqual([{ id: "ichi", slots: [] }]);
  f.reply(created(1, { conversion: set(range(0, 19), 123456), base: set(range(0, 19), 1), spanA: set(range(5, 24), 9999999), spanB: set(range(5, 24), -100), lagging: set(range(0, 14), 0.01) }));
  const choices = f.layer.priceLegendValues();
  expect(choices[0]?.slots[2]).toContain("9,999,999");
  expect(choices[0]?.slots[0]).toContain("—");
  for (const t of [null, ...range(0, 24).map(at)]) for (const row of f.layer.rows(t).filter((row) => !row.panel)) {
    row.values.forEach((value, slot) => expect(choices.find((choice) => choice.id === row.id)?.slots[slot]).toContain(value.text));
  }
  expect(f.layer.rows(at(24))[0]?.values[2]?.text).toBe("9,999,999");
  f.layer.clear();
  expect(f.layer.priceLegendValues()).toEqual([{ id: "ichi", slots: [] }]);
  f.layer.setConfigs([], []);
  expect(f.layer.priceLegendValues()).toEqual([]);
  f.layer.dispose();
});


test("가격 범례 원천은 pending·hidden·error·패널 이동과 재계산 뒤의 현재 상태만 남긴다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  const check = () => {
    const choices = f.layer.priceLegendValues();
    for (const t of [null, ...range(0, 24).map(at)]) for (const row of f.layer.rows(t).filter((row) => !row.panel)) {
      row.values.forEach((value, i) => expect(choices.find((choice) => choice.id === row.id)?.slots[i]).toContain(value.text));
    }
    return choices;
  };
  expect(check()[0]?.slots).toEqual([]);
  f.reply(created(1));
  expect(check()[0]?.slots).toHaveLength(6);
  f.layer.setConfigs([{ ...ICHIMOKU, visible: false }], []);
  expect(f.layer.rows(at(0))[0]?.state).toBe("hidden");
  expect(check()[0]?.slots).toEqual([]);
  f.layer.setConfigs([ICHIMOKU], []);
  expect(f.layer.rows(at(0))[0]?.state).toBe("pending");
  expect(check()[0]?.slots).toEqual([]);
  f.reply(created(latestCreate(f).gen));
  f.breakWorker();
  expect(f.layer.rows(at(0))[0]?.state).toBe("calc");
  expect(check()[0]?.slots).toEqual([]);
  f.layer.setConfigs([{ ...ICHIMOKU, panel: "p" }], [{ id: "p", stretch: .25 }]);
  expect(check()).toEqual([]);
  f.layer.setConfigs([{ ...ICHIMOKU, panel: "missing" }], []);
  expect(check()).toHaveLength(1);
  f.layer.dispose();
});

test("재무 패널의 실제 등록 시각은 기술 결측값에 포함되고 재무 텍스트는 가격 원천에 들어오지 않는다", () => {
  const financial: IndicatorConfig = { id: "finance", spec: { kind: "debt_ratio" }, panel: "missing", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const f = fixture("Q", [ICHIMOKU, financial]);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1, perLine(() => set(range(0, 19), 1))));
  expect(f.layer.priceLegendValues()[0]?.slots.every((slot) => !slot.includes("—"))).toBe(true);
  const point: FinancialPoint = { businessYear: 2026, reportCode: "11013", status: "available", reason: null, value: 987654321, reportedValue: null, period: { kind: "instant", date: "2026-03-31" }, priceBucket: at(25), basis: "CFS", currency: "KRW", inputs: [] };
  const page: FinancialsPage = { symbol: "005930", period: "Q", status: "ready", reason: null, failure: null, corpCode: null, fiscalMonth: 3, shareClass: null, shareClassReason: null, lastCheckedAt: null, lastAttemptAt: null, disclosureFailure: null, refreshVersion: 0, disclosureVersion: 0, latestCorrections: true, progress: { total: 1, completed: 1, failed: 0, pending: 0 }, series: [{ metric: "debt_ratio", points: [point] }] };
  f.layer.setFinancials(page);
  const choices = f.layer.priceLegendValues();
  expect(choices.map((row) => row.id)).toEqual(["ichi"]);
  expect(choices[0]?.slots.every((slot) => slot.includes("—"))).toBe(true);
  const finance = f.layer.rows(at(25)).find((row) => row.id === "finance");
  expect(finance?.panel).toMatchObject({ index: -1 });
  expect(finance?.values[0]?.text).toContain("987,654,321");
  expect(JSON.stringify(choices)).not.toContain("987,654,321");
  f.layer.setFinancials(null);
  expect(f.layer.priceLegendValues()[0]?.slots.every((slot) => !slot.includes("—"))).toBe(true);
  f.layer.dispose();
});


test.each([false, true])("가격·지수·소수 지표·거래량의 원천 슬롯은 각각의 실제 표시 formatter를 따른다 (지수=%s)", (isIndex) => {
  const configs = [{ ...HIDDEN_MA, visible: true }, { ...RSI, panel: "price" }, { ...VOLUME, panel: "price" }];
  const f = fixture("1m", configs, [], isIndex);
  f.layer.reset({ bars: [{ ...bar(0), v: 2000000 }, { ...bar(1), v: 3000000 }], current: null, nextBefore: null });
  f.reply({ type: "created", chart: 1, results: configs.filter((config) => config.spec.kind !== "volume").map((config) => ({ id: config.id, gen: latestCreate(f).gen, ok: true, lines: specLines(config.spec).filter((id) => id !== "financial").map((id) => ({ id, shift: 0 })), draws: specLines(config.spec).map(() => set([0, 1], 123.456)) })) });
  const choices = f.layer.priceLegendValues();
  expect(choices.find((row) => row.id === HIDDEN_MA.id)?.slots[0]).toContain(isIndex ? "123.46" : "123");
  expect(choices.find((row) => row.id === RSI.id)?.slots[0]).toContain("123.46");
  expect(choices.find((row) => row.id === VOLUME.id)?.slots[0]).toContain("200만");
  for (const t of [null, at(0), at(1)]) for (const row of f.layer.rows(t)) row.values.forEach((value, i) => expect(choices.find((choice) => choice.id === row.id)?.slots[i]).toContain(value.text));
  f.layer.dispose();
});

test("지표 설정을 그리다 차트가 던져도 범례 원천을 다시 만들도록 한 번 요청하고 예외는 그대로 올린다", () => {
  let requested = 0;
  const failing = () => { throw new Error("pane gone"); };
  const chart = { addSeries: failing, addCustomSeries: failing, removeSeries: () => {}, panes: () => [] };
  const layer = new IndicatorLayer(
    { chart: chart as unknown as IChartApi, tokens: () => TOKENS, isIndex: () => false, period: () => "1m", requestFrame: () => { requested++; }, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw() },
    () => ({ chart: 1, post: () => {}, close: () => {} }),
  );
  expect(() => layer.setConfigs([ICHIMOKU], [])).toThrow("pane gone");
  expect(requested).toBe(1);
  expect(layer.rows(null).map((row) => row.id)).toEqual([ICHIMOKU.id]);
});

test("가격 지표 범례 원천은 끝점 체결만 반영해 같은 모양은 버전을 유지하고 자릿수 증감과 결측 전환은 버전을 올린다", () => {
  const ma: IndicatorConfig = { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const overVolume: IndicatorConfig = { ...VOLUME, panel: "price" };
  const f = fixture("1m", [ma, overVolume], []);
  const bars = range(0, 9).map((m) => ({ ...bar(m, 50_000 + m * 100), v: 1_000 + m * 10 }));
  f.layer.reset(history(bars));
  f.reply({ type: "created", chart: 1, results: [{ id: ma.id, gen: latestCreate(f).gen, ok: true, lines: [{ id: "ma", shift: 0 }], draws: [set(range(4, 9), 50_500)] }] });
  const initial = f.layer.priceLegendValues();
  const maValues = initial.find((row) => row.id === ma.id)!.slots[0]!;
  const volValues = initial.find((row) => row.id === overVolume.id)!.slots[0]!;
  const maTracked = trackedValuesOf(maValues)!;
  const volTracked = trackedValuesOf(volValues)!;
  expect(maValues).toEqual(["50,500", "50,500", "50,500", "50,500", "50,500", "50,500", "—"]);
  expect(volValues.at(-1)).toBe("1,090");
  const maVersion = maTracked.shapeVersion;
  const volVersion = volTracked.shapeVersion;

  const live1 = { ...bar(10, 51_000), v: 1_200 };
  f.layer.advance(history(bars, live1), live1, "live");
  f.reply({ type: "tail", chart: 1, results: [{ id: ma.id, gen: latestCreate(f).gen, ok: true, draws: [update(10, 51_200)] }] });
  expect(f.layer.priceLegendValues().find((row) => row.id === ma.id)!.slots[0]).toEqual(["50,500", "50,500", "50,500", "50,500", "50,500", "50,500", "51,200", "—"]);
  expect(maTracked.shapeVersion).toBe(maVersion);
  expect(volTracked.shapeVersion).toBe(volVersion);

  const live2 = { ...bar(10, 120_000), v: 250_000 };
  f.layer.advance(history(bars, live2), live2, "live");
  f.reply({ type: "tail", chart: 1, results: [{ id: ma.id, gen: latestCreate(f).gen, ok: true, draws: [update(10, 120_000)] }] });
  expect(f.layer.priceLegendValues().find((row) => row.id === ma.id)!.slots[0]!.slice(-2)).toEqual(["120,000", "—"]);
  expect(f.layer.priceLegendValues().find((row) => row.id === overVolume.id)!.slots[0]!.at(-1)).toBe("25만");
  expect(maTracked.shapeVersion).toBe(maVersion + 1);
  expect(volTracked.shapeVersion).toBe(volVersion + 1);

  const live3 = { ...bar(10, 52_000), v: 1_500 };
  f.layer.advance(history(bars, live3), live3, "live");
  f.reply({ type: "tail", chart: 1, results: [{ id: ma.id, gen: latestCreate(f).gen, ok: true, draws: [update(10, 52_000)] }] });
  expect(f.layer.priceLegendValues().find((row) => row.id === ma.id)!.slots[0]!.slice(-2)).toEqual(["52,000", "—"]);
  expect(f.layer.priceLegendValues().find((row) => row.id === overVolume.id)!.slots[0]!.at(-1)).toBe("1,500");
  expect(maTracked.shapeVersion).toBe(maVersion + 2);
  expect(volTracked.shapeVersion).toBe(volVersion + 2);
  f.layer.dispose();
});

const TOTALS: IndicatorConfig = { id: "totals", spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: false }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } };

function totalsView(values: Record<number, [number, number]>, state: QuoteState = "ready"): QuoteView<QuoteTotalPoint> {
  const points = new Map(
    Object.entries(values).map(([minute, [ask, bid]]) => [
      at(Number(minute)),
      {
        t: at(Number(minute)),
        ask,
        bid,
        askWon: ask * 100_000,
        bidWon: bid * 100_000,
        askBandWon: ask * 50_000,
        bidBandWon: bid * 50_000,
        askSpanPpm: 5_000,
        bidSpanPpm: 5_000,
      },
    ]),
  );
  return { state, at: (t) => points.get(t) };
}

function totalsFixture(minutes: number[]) {
  const f = fixture("1m", [TOTALS], [{ id: "quotes", stretch: 0.25 }]);
  f.layer.reset({ bars: minutes.map((m) => bar(m)), current: null, nextBefore: null });
  const [net] = f.series as [FakeSeries];
  return { ...f, net };
}

const netAt = (minute: number, value: number, extra: { break?: true } = {}): Datum => ({ time: toChartTime(at(minute)), value, base: value, color: value > 0 ? TOKENS.down : TOKENS.up, ...extra });

test("총잔량은 매도에서 매수를 뺀 면 하나로 봉이 있는 자리에 그리고 빈 봉에서 끊는다", () => {
  const f = totalsFixture(range(0, 5));
  f.layer.setQuoteTotals(totalsView({ 0: [10, 20], 1: [11, 25], 3: [23, 13], 4: [14, 26], 99: [1, 1] }));
  f.layer.flush();
  expect(f.series).toHaveLength(1);
  expect(f.net.data).toEqual([netAt(0, -10), netAt(1, -14), netAt(3, 10, { break: true }), netAt(4, -12)]);
  expect(f.net.pane).toBe(1);
  expect(f.sent.filter((m) => m.type === "create")).toEqual([]);

  f.layer.setQuoteTotals(totalsView({ 2: [12, 22] }));
  f.layer.flush();
  expect(f.net.data).toEqual([netAt(2, -10, { break: true })]);
  f.layer.setQuoteTotals(null);
  f.layer.flush();
  expect(f.net.data).toEqual([]);
});

test("총잔량 꼬리가 바뀌면 바뀐 봉만 고쳐 그린다", () => {
  const f = totalsFixture(range(0, 5));
  const values: Record<number, [number, number]> = { 0: [10, 20], 1: [11, 21], 2: [12, 22], 3: [13, 23], 4: [14, 24], 5: [15, 25] };
  f.layer.setQuoteTotals(totalsView(values));
  f.layer.flush();
  const sets = f.net.setDataCalls;
  f.layer.setQuoteTotals(totalsView({ ...values, 4: [44, 24], 5: [55, 60], 6: [16, 28] }), at(4));
  f.layer.flush();
  expect(f.net.data.slice(3)).toEqual([netAt(3, -10), netAt(4, 20), netAt(5, -5)]);

  const six = bar(6);
  f.layer.advance({ bars: range(0, 5).map((m) => bar(m)), current: six, nextBefore: null }, six, "live");
  f.layer.flush();
  expect(lastOf(f.net)).toEqual(netAt(6, -12));
  const eight = bar(8);
  f.layer.advance({ bars: [...range(0, 6).map((m) => bar(m))], current: eight, nextBefore: null }, eight, "live");
  f.layer.flush();
  expect(lastOf(f.net)).toEqual(netAt(6, -12));
  expect(f.net.setDataCalls).toBe(sets);
  expect(f.net.rejected).toEqual([]);

  f.layer.setQuoteTotals(totalsView({ ...values, 4: [44, 24] }), at(5));
  f.layer.flush();
  expect(f.net.data.map((d) => d.value)).toEqual([-10, -10, -10, -10, 20, -10]);
});

test("총잔량 따로 보기는 매도와 매수를 각각 양수 선으로 그리고 꼬리를 이어 그린다", () => {
  const split: IndicatorConfig = { ...TOTALS, spec: { kind: "quoteTotals", view: "split", showAsk: true, showBid: true, unit: "shares", showRatio: true } };
  const f = fixture("1m", [split], [{ id: "quotes", stretch: 0.25 }]);
  f.layer.reset({ bars: range(0, 3).map((m) => bar(m)), current: null, nextBefore: null });
  f.layer.setQuoteTotals(totalsView({ 0: [10, 20], 1: [11, 25], 3: [23, 13], 4: [30, 40] }));
  f.layer.flush();
  const [ask, bid] = f.series as [FakeSeries, FakeSeries];
  expect(f.series).toHaveLength(2);
  expect(ask.data.map((d) => d.value)).toEqual([10, 11, 23]);
  expect(bid.data.map((d) => d.value)).toEqual([20, 25, 13]);
  const next = bar(4);
  f.layer.advance({ bars: range(0, 3).map((m) => bar(m)), current: next, nextBefore: null }, next, "live");
  f.layer.flush();
  expect([lastOf(ask)?.value, lastOf(bid)?.value]).toEqual([30, 40]);
});

test("총잔량 범례는 값과 수집하지 않는 종목을 알린다", () => {
  const f = totalsFixture(range(0, 5));
  const row = () => f.layer.rows(at(3)).find((r) => r.id === "totals")!;
  f.layer.setQuoteTotals(totalsView({}, "loading"));
  expect(row().state).toBe("pending");
  f.layer.setQuoteTotals(totalsView({ 3: [61_287, 110_859] }));
  expect(row()).toMatchObject({ name: "총잔량", state: "ok" });
  expect(row().values).toEqual([{ text: `−${formatVolume(110_859 - 61_287)}`, color: TOKENS.up }]);
  f.layer.setQuoteTotals(totalsView({}));
  expect(row().values.map((v) => v.text)).toEqual(["—"]);
  f.layer.setQuoteTotals(totalsView({}, "notCollected"));
  expect(row().values.map((v) => v.text)).toEqual(["자료를 받지 않는 종목"]);
  f.layer.setQuoteTotals(totalsView({}, "disabled"));
  expect(row().values.map((v) => v.text)).toEqual(["자료 폴더 미설정"]);
  f.layer.setQuoteTotals(totalsView({}, "failed"));
  expect(row().values.map((v) => v.text)).toEqual(["호가 자료 조회 실패"]);
});

const DEPTH: IndicatorConfig = { id: "heat", spec: { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false }, panel: "price", visible: true, style: { colors: ["down", "up"], width: 1 } };

function depthView(points: Record<number, Pick<QuoteDepthPoint, "asks" | "bids">>, state: QuoteState = "ready"): QuoteView<QuoteDepthPoint> {
  const known = new Map(Object.entries(points).map(([minute, sides]) => [at(Number(minute)), { t: at(Number(minute)), ...sides }]));
  return { state, at: (t) => known.get(t) };
}

test("히트맵 범례는 가장 두꺼운 매도·매수 단을 알린다", () => {
  const f = fixture("1m", [DEPTH], []);
  f.layer.reset({ bars: range(0, 5).map((m) => bar(m)), current: null, nextBefore: null });
  const row = () => f.layer.rows(at(3)).find((r) => r.id === "heat")!;
  const show = (view: QuoteView<QuoteDepthPoint>) => f.layer.setQuoteDepths(new Map([["heat", view]]));
  show(depthView({}, "loading"));
  expect(row().state).toBe("pending");
  show(depthView({ 3: { asks: [[193_300, 9_000], [193_400, 9_000], [193_500, 10]], bids: [[193_200, 5], [193_100, 12_345]] } }));
  expect(row()).toMatchObject({ name: "호가 잔량 히트맵", state: "ok", panel: null });
  expect(row().values).toEqual([
    { text: `${formatPrice(193_300, false)} ${formatVolume(9_000)}`, color: TOKENS.down },
    { text: `${formatPrice(193_100, false)} ${formatVolume(12_345)}`, color: TOKENS.up },
  ]);
  show(depthView({}));
  expect(row().values.map((v) => v.text)).toEqual(["—", "—"]);
  show(depthView({}, "notCollected"));
  expect(row().values.map((v) => v.text)).toEqual(["자료를 받지 않는 종목"]);
  show(depthView({}, "disabled"));
  expect(row().values.map((v) => v.text)).toEqual(["자료 폴더 미설정"]);
  show(depthView({}, "failed"));
  expect(row().values.map((v) => v.text)).toEqual(["호가 자료 조회 실패"]);

  const teal = normalizeHex("#4FC7B8")!;
  f.layer.setConfigs([{ ...DEPTH, style: { ...DEPTH.style, colors: [teal, "up"] } }], []);
  show(depthView({ 3: { asks: [[193_300, 1]], bids: [] } }));
  expect(row().values).toEqual([{ text: `${formatPrice(193_300, false)} ${formatVolume(1)}`, color: teal }, { text: "—", color: TOKENS.up }]);

  f.layer.setConfigs([{ ...DEPTH, style: { ...DEPTH.style, colors: ["ind-4", "ind-7"] } }], []);
  expect(row().values).toEqual([{ text: `${formatPrice(193_300, false)} ${formatVolume(1)}`, color: TOKENS.ind["ind-4"] }, { text: "—", color: TOKENS.ind["ind-7"] }]);
});

test("히트맵은 선을 만들지 않고 설정을 바꿔도 다른 선을 다시 만들지 않는다", () => {
  const f = fixture("1m", [ICHIMOKU, DEPTH], []);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  expect(f.series).toHaveLength(LINES.length + 1);
  for (const maxOpacity of [0.5, 0.3, 0.9]) f.layer.setConfigs([ICHIMOKU, { ...DEPTH, spec: { ...DEPTH.spec, maxOpacity } as IndicatorConfig["spec"] }], []);
  f.layer.setConfigs([ICHIMOKU, { ...DEPTH, visible: false }], []);
  expect(f.series).toHaveLength(LINES.length + 1);
  expect(f.active).toHaveLength(LINES.length + 1);
  expect(f.sent.filter((m) => m.type === "create").every((m) => m.type === "create" && m.engines.every((engine) => engine.id === "ichi"))).toBe(true);
});

test("분봉과 일봉 전환으로 히트맵이나 끝 패널 총잔량이 드나들어도 기존 가격·패널 지표 선은 다시 만들지 않는다", () => {
  const intradayPanels: Panel[] = [...VOLUME_PANELS, { id: "quotes", stretch: 0.25 }];
  const intradayConfigs: IndicatorConfig[] = [ICHIMOKU, DEPTH, VOLUME, TOTALS];
  const dailyConfigs: IndicatorConfig[] = [ICHIMOKU, VOLUME];
  const f = fixture("1m", intradayConfigs, intradayPanels);
  const keptBefore = [...f.active.slice(0, LINES.length + 2)];
  const totalCreated = f.series.length;

  f.layer.setConfigs(dailyConfigs, VOLUME_PANELS);
  expect(f.active).toEqual(keptBefore);
  expect(f.series).toHaveLength(totalCreated);

  f.layer.setConfigs(intradayConfigs, intradayPanels);
  expect(f.active.slice(0, LINES.length + 2)).toEqual(keptBefore);
  expect(f.active).toHaveLength(LINES.length + 3);
  expect(f.active.at(-1)?.pane).toBe(2);
  expect(f.series).toHaveLength(totalCreated + 1);
});

test("하단 패널 지표가 있는 상태에서 가격 지표의 스펙이 바뀌면 가격 시리즈를 패널 시리즈보다 앞 순서로 유지한다", () => {
  const ma5: IndicatorConfig = { id: "ma", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const ma10: IndicatorConfig = { ...ma5, spec: { kind: "ma", method: "sma", period: 10 } };
  const panels: Panel[] = [...VOLUME_PANELS, { id: "r", stretch: 0.25 }];
  const f = fixture("1m", [ma5, VOLUME, RSI], panels);
  expect(f.active.map((s) => s.pane)).toEqual([0, 1, 2]);
  f.layer.setConfigs([ma10, VOLUME, RSI], panels);
  expect(f.active.map((s) => s.pane)).toEqual([0, 1, 2]);
});

test("계층별 CVD의 모든 계층이 꺼져도 빈 패널의 pane 자리를 유지해 아래 패널이 위로 밀리지 않는다", () => {
  const emptyCvd: IndicatorConfig = {
    id: "cvd",
    spec: { kind: "tickCvd", showWhale: false, showLarge: false, showMid: false, showRetail: false },
    panel: "p-cvd",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const program: IndicatorConfig = {
    id: "prog",
    spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
    panel: "p-prog",
    visible: true,
    style: { colors: ["ind-2"], width: 1 },
  };
  const panels: Panel[] = [
    { id: "p-cvd", stretch: 0.25 },
    { id: "p-prog", stretch: 0.25 },
  ];
  const f = fixture("1m", [emptyCvd, program], panels);
  expect(f.active.map((s) => s.pane)).toEqual([1, 2]);
  expect(optionOf(f.active[0]!, "visible")).toBe(false);
  expect(optionOf(f.active[1]!, "visible")).toBe(true);

  const restoredCvd: IndicatorConfig = {
    ...emptyCvd,
    spec: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: false },
  };
  f.layer.setConfigs([restoredCvd, program], panels);
  expect(f.active.map((s) => s.pane)).toEqual([1, 2]);
  expect(optionOf(f.active[0]!, "visible")).toBe(true);
});

test("reset 호출 시 미세 수급 범위를 무효화해 재조회하고, 일반 실시간 advance에서는 재조회하지 않는다", async () => {
  let cvdFetches = 0;
  const cvd: IndicatorConfig = {
    id: "cvd",
    spec: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: false },
    panel: "p-cvd",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const panels: Panel[] = [{ id: "p-cvd", stretch: 0.25 }];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    return s;
  };
  const chart = { addSeries: add, addCustomSeries: add, removeSeries: () => {}, panes: () => [] };
  const layer = new IndicatorLayer(
    { chart: chart as unknown as IChartApi, tokens: () => TOKENS, isIndex: () => false, period: () => "1m", requestFrame: () => {}, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw() },
    () => ({ chart: 1, post: () => {}, close: () => {} }),
    undefined,
    {
      fetchTickCvd: async () => {
        cvdFetches++;
        return {
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [{ t: at(0), whaleNetMillionWon: cvdFetches * 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }],
        };
      },
    },
  );
  layer.setMicroTarget({ symbol: "005930", period: "1m" }, false);
  layer.setConfigs([cvd], panels);
  layer.reset(history([bar(0), bar(1)]));
  await Promise.resolve();
  await Promise.resolve();
  expect(cvdFetches).toBe(1);

  const live = bar(2);
  layer.advance(history([bar(0), bar(1)], live), live, "live");
  await Promise.resolve();
  expect(cvdFetches).toBe(1);

  layer.reset(history([bar(0), bar(1), bar(2)]));
  await Promise.resolve();
  await Promise.resolve();
  expect(cvdFetches).toBe(2);
  expect(layer.rows(at(0))[0]?.values[0]?.text).toBe("초대형 +2.00억");
  layer.dispose();
});

test("일목균형표 style.ichimoku 토글과 구름 불투명도 변경은 시리즈 재생성 없이 옵션과 범례에 반영된다", () => {
  const f = fixture("1m", [ICHIMOKU], []);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const cloud = f.series[LINES.length]!;
  const createdSeriesCount = f.series.length;
  const workerCreatesBefore = f.sent.filter((m) => m.type === "create").length;

  expect(LINES.map((id) => optionOf(f.line(id), "visible"))).toEqual([true, true, true, true, true]);
  expect(optionOf(cloud, "visible")).toBe(true);
  expect(optionOf(cloud, "opacity")).toBe(0.18);

  const cloudOnly: IndicatorConfig = {
    ...ICHIMOKU,
    style: {
      ...ICHIMOKU.style,
      ichimoku: {
        showCloud: true,
        showConversion: false,
        showBase: false,
        showSpanA: true,
        showSpanB: true,
        showLagging: false,
        cloudOpacity: 0.3,
      },
    },
  };
  f.layer.setConfigs([cloudOnly], []);

  expect(f.series).toHaveLength(createdSeriesCount);
  expect(f.sent.filter((m) => m.type === "create")).toHaveLength(workerCreatesBefore);
  expect(LINES.map((id) => optionOf(f.line(id), "visible"))).toEqual([false, false, true, true, false]);
  expect(optionOf(cloud, "visible")).toBe(true);
  expect(optionOf(cloud, "opacity")).toBe(0.3);
  expect(f.layer.rows(at(10))[0]?.values).toHaveLength(3);

  const cloudOff: IndicatorConfig = {
    ...cloudOnly,
    style: {
      ...cloudOnly.style,
      ichimoku: { ...cloudOnly.style.ichimoku!, showCloud: false, showSpanA: false, showSpanB: false },
    },
  };
  f.layer.setConfigs([cloudOff], []);
  expect(LINES.map((id) => optionOf(f.line(id), "visible"))).toEqual([false, false, false, false, false]);
  expect(optionOf(cloud, "visible")).toBe(false);
  expect(f.layer.rows(at(10))[0]?.values).toEqual([]);
  expect(f.layer.priceLegendValues().find((row) => row.id === ICHIMOKU.id)?.slots).toEqual([]);

  const onlyCloudVisible: IndicatorConfig = {
    ...cloudOff,
    style: {
      ...cloudOff.style,
      ichimoku: { ...cloudOff.style.ichimoku!, showCloud: true, showSpanA: false, showSpanB: false },
    },
  };
  f.layer.setConfigs([onlyCloudVisible], []);
  expect(f.layer.rows(at(10))[0]?.values).toHaveLength(1);
  expect(f.layer.rows(at(10))[0]?.values[0]?.text).toMatch(/^(양운|음운) /);
  expect(f.layer.priceLegendValues().find((row) => row.id === ICHIMOKU.id)?.slots).toHaveLength(1);
});

test("일목균형표 선 색과 선 굵기 변경은 시리즈 재생성 없이 모든 선 옵션과 범례에 즉시 반영된다", () => {
  const f = fixture("1m", [ICHIMOKU], []);
  f.theme.tokens = {
    ...TOKENS,
    chartBg: "#0B0B0B",
    up: "#FF7272",
    down: "#6FABFF",
    ind: {
      "ind-1": "#E3BE76",
      "ind-2": "#B9A6FF",
      "ind-3": "#73D0BD",
      "ind-4": "#F49C73",
      "ind-5": "#A8B693",
      "ind-6": "#6EC7F2",
      "ind-7": "#F095C8",
      "ind-8": "#D8DFE8",
      "ind-9": "#00A3B4",
      "ind-10": "#DC62F2",
      "ind-11": "#7EE048",
      "ind-12": "#4D8EFF",
      "ind-13": "#987949",
      "ind-14": "#E24701",
      "ind-15": "#7D77AA",
      "ind-16": "#AD7280",
      "ind-17": "#E6229C",
      "ind-18": "#518C00",
      "ind-19": "#058E6D",
      "ind-20": "#FFBCBC",
      "ind-21": "#F2D1FF",
      "ind-22": "#8661FF",
      "ind-23": "#FF1F6C",
      "ind-24": "#FE0132",
    },
  } as ThemeTokens;
  f.layer.setTheme();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const createdSeriesCount = f.series.length;

  expect(LINES.map((id) => optionOf(f.line(id), "lineWidth"))).toEqual([1.6, 2, 1, 1, 1.2]);
  expect(optionOf(f.line("conversion"), "color")).toBe("#E3BE76");
  expect(optionOf(f.line("base"), "color")).toBe("#B9A6FF");
  expect(optionOf(f.line("spanA"), "color")).toBe("#FF7272");
  expect(optionOf(f.line("spanB"), "color")).toBe("#6FABFF");
  expect(optionOf(f.line("lagging"), "color")).toBe("#A8B693");
  expect(f.layer.rows(at(10))[0]?.color).toBe("#E3BE76");

  const restyled: IndicatorConfig = {
    ...ICHIMOKU,
    style: {
      colors: ["ind-4", "ind-5", "ind-6", "ind-7", "ind-8"],
      width: 3,
    },
  };
  f.layer.setConfigs([restyled], []);

  expect(f.series).toHaveLength(createdSeriesCount);
  expect(LINES.map((id) => optionOf(f.line(id), "lineWidth"))).toEqual([3.6, 4, 3, 3, 3.2]);
  expect(optionOf(f.line("conversion"), "color")).toBe("#F49C73");
  expect(optionOf(f.line("base"), "color")).toBe("#A8B693");
  expect(optionOf(f.line("spanA"), "color")).toBe("#6EC7F2");
  expect(optionOf(f.line("spanB"), "color")).toBe("#F095C8");
  expect(optionOf(f.line("lagging"), "color")).toBe("#D8DFE8");
  const cloud = f.series[LINES.length]!;
  expect(optionOf(cloud, "bullColor")).toBe("#6EC7F2");
  expect(optionOf(cloud, "bearColor")).toBe("#F095C8");
  const row = f.layer.rows(at(10))[0]!;
  expect(row.color).toBe("#F49C73");
  expect(row.values.map((v) => v.color)).toEqual(["#F49C73", "#A8B693", "#6EC7F2", "#F095C8", "#D8DFE8", "#6EC7F2"]);

  const customBull = normalizeHex("#E8A838")!;
  const customBear = normalizeHex("#9B7EDE")!;
  const customCloud: IndicatorConfig = {
    ...restyled,
    style: {
      ...restyled.style,
      colors: ["ind-4", "ind-5", customBull, customBear, "ind-8"],
      ichimoku: {
        showCloud: true,
        showConversion: false,
        showBase: false,
        showSpanA: true,
        showSpanB: true,
        showLagging: false,
        cloudOpacity: 0.18,
      },
    },
  };
  f.layer.setConfigs([customCloud], []);

  expect(f.series).toHaveLength(createdSeriesCount);
  expect(optionOf(f.line("spanA"), "color")).toBe(customBull);
  expect(optionOf(f.line("spanB"), "color")).toBe(customBear);
  expect(optionOf(cloud, "bullColor")).toBe(customBull);
  expect(optionOf(cloud, "bearColor")).toBe(customBear);
  const cloudRow = f.layer.rows(at(10))[0]!;
  expect(cloudRow.color).toBe(customBull);
  expect(cloudRow.values.map((v) => v.color)).toEqual([customBull, customBear, customBull]);

  const resetCloud: IndicatorConfig = {
    ...customCloud,
    style: {
      ...customCloud.style,
      colors: ["ind-4", "ind-5", "up", "down", "ind-8"],
    },
  };
  f.layer.setConfigs([resetCloud], []);
  expect(optionOf(f.line("spanA"), "color")).toBe("#FF7272");
  expect(optionOf(f.line("spanB"), "color")).toBe("#6FABFF");
  expect(optionOf(cloud, "bullColor")).toBe("#FF7272");
  expect(optionOf(cloud, "bearColor")).toBe("#6FABFF");
  expect(f.layer.rows(at(10))[0]?.color).toBe("#FF7272");
});

test("일목균형표 기간 파라미터 변경은 워커 엔진을 다시 계산하고 새 선·구름·범례에 반영한다", () => {
  const f = fixture("1m", [ICHIMOKU], []);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));

  const updatedSpec: IndicatorConfig = {
    ...ICHIMOKU,
    spec: { kind: "ichimoku", conversion: 7, base: 22, spanB: 44, displacement: 22 },
    style: {
      colors: ["ind-4", "ind-5", "ind-6", "ind-7", "ind-8"],
      width: 2,
      ichimoku: {
        showCloud: true,
        showConversion: true,
        showBase: false,
        showSpanA: true,
        showSpanB: true,
        showLagging: true,
        cloudOpacity: 0.28,
      },
    },
  };
  f.layer.setConfigs([updatedSpec], []);

  const createMsg = f.sent.filter((m) => m.type === "create").at(-1);
  expect(createMsg?.type).toBe("create");
  if (createMsg?.type === "create") {
    const request = createMsg.engines[0]!;
    expect("spec" in request && JSON.parse(request.spec)).toEqual(updatedSpec.spec);
    const nextDraws: Draws = {
      conversion: set(range(0, 19), 200),
      base: set(range(0, 19), 180),
      spanA: set(range(5, 24), 210),
      spanB: set(range(5, 24), 190),
      lagging: set(range(0, 14), 170),
    };
    f.reply(created(createMsg.gen, nextDraws));
  }

  const activeLines = f.active.slice(0, LINES.length);
  const activeCloud = f.active[LINES.length]!;
  expect(activeLines.map((s) => optionOf(s, "visible"))).toEqual([true, false, true, true, true]);
  expect(activeLines.map((s) => optionOf(s, "lineWidth"))).toEqual([2.6, 3, 2, 2, 2.2]);
  expect(optionOf(activeCloud, "opacity")).toBe(0.28);
  expect(activeCloud.data.length).toBeGreaterThan(0);
  const row = f.layer.rows(at(10))[0]!;
  expect(row.name).toBe("일목균형표 7 22 44 22");
  expect(row.values.map((v) => v.text)).toEqual([formatPrice(200, false), formatPrice(210, false), formatPrice(190, false), formatPrice(170, false), "양운 10.0%"]);
});

const withConversion = (conversion: number): IndicatorConfig => ({ ...ICHIMOKU, spec: { kind: "ichimoku", conversion, base: 5, spanB: 8, displacement: 6 } });
const everyLine = (v: number): Draws => ({ conversion: set(range(0, 19), v), base: set(range(0, 19), v), spanA: set(range(5, 24), v), spanB: set(range(5, 24), v), lagging: set(range(0, 14), v) });
const createGens = (sent: ToWorker[]) => sent.flatMap((m) => (m.type === "create" ? [m.gen] : []));

test("숫자만 바꾸면 선을 지우지 않고 다시 계산해 답이 온 뒤 점을 바꾼다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const before = [...f.active];
  const drawnBefore = f.line("conversion").data;

  f.layer.setConfigs([withConversion(4)], []);

  expect(f.active).toEqual(before);
  expect(f.line("conversion").data).toEqual(drawnBefore);
  expect(f.sent.filter((m) => m.type === "drop")).toEqual([]);
  expect(createGens(f.sent)).toEqual([1, 2]);

  f.reply(created(2, everyLine(7)));
  expect(f.line("conversion").data.map((d) => d.value)).toEqual(range(0, 19).map(() => 7));
});

test("값이 연달아 바뀌면 늦게 온 앞 계산은 그리지 않는다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  f.layer.setConfigs([withConversion(4)], []);
  f.layer.setConfigs([withConversion(5)], []);

  f.reply(created(2, everyLine(7)));
  expect(f.line("conversion").data.at(-1)?.value).toBe(1);

  f.reply(created(3, everyLine(9)));
  expect(f.line("conversion").data.at(-1)?.value).toBe(9);
});

test("candlesOnTop 설정은 거래량 겹침·일목 구름을 캔들 뒤에 두고 나머지 가격 패널 지표와 캔들의 순서를 바꾼다", () => {
  let candlesOnTop = false;
  const active: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    active.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: (s: FakeSeries) => {
      const idx = active.indexOf(s);
      if (idx >= 0) active.splice(idx, 1);
    },
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "D",
      candlesOnTop: () => candlesOnTop,
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => draw(),
    },
    () => ({ chart: 1, post: () => {}, close: () => {} }),
  );
  const volOverPrice: IndicatorConfig = { id: "vol", spec: { kind: "volume", maPeriod: 20 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const ma5: IndicatorConfig = { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } };
  const ma20: IndicatorConfig = { id: "ma20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-3"], width: 1 } };
  const main = new FakeSeries();
  layer.attachMainSeries(main as unknown as ISeriesApi<SeriesType, Time>);
  layer.setConfigs([volOverPrice, ICHIMOKU, ma5], []);

  const [volBars, volMa, ...rest] = active;
  const ichiLines = rest.slice(0, LINES.length);
  const ichiCloud = rest[LINES.length]!;
  const ma5Line = rest[LINES.length + 1]!;
  const overlays = [volMa!, ...ichiLines, ma5Line];

  expect(volBars!.order).toBeLessThan(main.order!);
  expect(ichiCloud.order).toBeLessThan(main.order!);
  for (const overlay of overlays) expect(overlay.order).toBeGreaterThan(main.order!);

  candlesOnTop = true;
  layer.syncPriceOrder();
  expect(volBars!.order).toBeLessThan(main.order!);
  expect(ichiCloud.order).toBeLessThan(main.order!);
  for (const overlay of overlays) expect(overlay.order).toBeLessThan(main.order!);
  expect(main.order).toBe(overlays.length + 2);

  layer.setConfigs([volOverPrice, ICHIMOKU, ma5, ma20], []);
  const ma20Line = active.at(-1)!;
  expect(ma20Line.order).toBeLessThan(main.order!);
  expect(main.order).toBe(overlays.length + 3);

  const main2 = new FakeSeries();
  layer.detachMainSeries(main as unknown as ISeriesApi<SeriesType, Time>);
  layer.attachMainSeries(main2 as unknown as ISeriesApi<SeriesType, Time>);
  expect(main2.order).toBe(overlays.length + 3);
  expect(ma20Line.order).toBeLessThan(main2.order!);

  candlesOnTop = false;
  layer.syncPriceOrder();
  expect(volBars!.order).toBeLessThan(main2.order!);
  expect(ichiCloud.order).toBeLessThan(main2.order!);
  for (const overlay of [...overlays, ma20Line]) expect(overlay.order).toBeGreaterThan(main2.order!);
  layer.dispose();
});

test("scalePriceOnly 설정은 가격 패널 지표와 일목 구름에만 autoscaleInfoProvider를 적용하고 거래량 겹침·하단 패널은 건드리지 않는다", () => {
  let scalePriceOnly = false;
  const active: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    active.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: (s: FakeSeries) => {
      const idx = active.indexOf(s);
      if (idx >= 0) active.splice(idx, 1);
    },
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "D",
      scalePriceOnly: () => scalePriceOnly,
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => draw(),
    },
    () => ({ chart: 1, post: () => {}, close: () => {} }),
  );
  const ma5: IndicatorConfig = { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const bb: IndicatorConfig = { id: "bb", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } };
  const volOverPrice: IndicatorConfig = { id: "vol", spec: { kind: "volume", maPeriod: 20 }, panel: "price", visible: true, style: { colors: ["ind-3"], width: 1 } };
  const panels: Panel[] = [{ id: "r", stretch: 0.25 }];
  layer.setConfigs([ma5, bb, ICHIMOKU, volOverPrice, RSI], panels);

  const ma5Line = active[0]!;
  const bbLines = active.slice(1, 4);
  const ichiLines = active.slice(4, 4 + LINES.length);
  const ichiCloud = active[4 + LINES.length]!;
  const volBars = active[5 + LINES.length]!;
  const volMa = active[6 + LINES.length]!;
  const rsiLine = active[7 + LINES.length]!;
  const priceOverlays = [ma5Line, ...bbLines, ...ichiLines, ichiCloud];
  const unaffected = [volBars, volMa, rsiLine];

  for (const s of priceOverlays) expect(optionOf(s, "autoscaleInfoProvider")).toBeUndefined();
  for (const s of unaffected) expect(s.options.some((o) => "autoscaleInfoProvider" in o)).toBe(false);

  scalePriceOnly = true;
  layer.syncPriceScale();
  for (const s of priceOverlays) {
    const provider = optionOf(s, "autoscaleInfoProvider");
    expect(typeof provider).toBe("function");
    expect((provider as () => unknown)()).toBeNull();
  }
  for (const s of unaffected) expect(s.options.some((o) => "autoscaleInfoProvider" in o)).toBe(false);

  const ma20: IndicatorConfig = { id: "ma20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-4"], width: 1 } };
  layer.setConfigs([ma5, bb, ICHIMOKU, volOverPrice, ma20, RSI], panels);
  const rebuiltOverlays = [...active.slice(0, 5 + LINES.length), active[7 + LINES.length]!];
  const rebuiltUnaffected = [active[5 + LINES.length]!, active[6 + LINES.length]!, active[8 + LINES.length]!];
  const rebuiltCloud = active[4 + LINES.length]!;
  for (const s of rebuiltOverlays) {
    const provider = optionOf(s, "autoscaleInfoProvider");
    expect(typeof provider).toBe("function");
    expect((provider as () => unknown)()).toBeNull();
  }
  for (const s of rebuiltUnaffected) expect(s.options.some((o) => "autoscaleInfoProvider" in o)).toBe(false);

  scalePriceOnly = false;
  layer.syncPriceScale();
  for (const s of rebuiltOverlays) expect(optionOf(s, "autoscaleInfoProvider")).toBeUndefined();
  for (const s of rebuiltUnaffected) expect(s.options.some((o) => "autoscaleInfoProvider" in o)).toBe(false);

  layer.refreshPriceFormat();
  expect(optionOf(rebuiltCloud, "priceFormat")).toBeDefined();
  layer.dispose();
});

test("워커 created·오류·broken 및 flush의 redraw는 preserve를 쓰고 일반 실시간 tail update는 guard만 쓴다", () => {
  const events: ("guard" | "preserve")[] = [];
  const active: FakeSeries[] = [];
  const port: { listener?: PortListener } = {};
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    active.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: (s: FakeSeries) => {
      const idx = active.indexOf(s);
      if (idx >= 0) active.splice(idx, 1);
    },
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "1m",
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => { events.push("guard"); draw(); },
      preserve: (draw) => { events.push("preserve"); draw(); },
    },
    (listener) => {
      port.listener = listener;
      return { chart: 1, post: () => {}, close: () => {} };
    },
  );
  layer.setConfigs([ICHIMOKU], []);
  layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  events.length = 0;

  port.listener?.message(structuredClone(created(1)));
  expect(events).toEqual(["preserve"]);

  events.length = 0;
  const bar20 = bar(20);
  layer.advance({ bars: CONFIRMED, current: bar20, nextBefore: null }, bar20, "live");
  port.listener?.message(structuredClone(tail(1, { conversion: update(20, 2), spanA: update(25, 2) })));
  layer.flush();
  expect(events).toEqual(["guard", "guard"]);

  events.length = 0;
  const bar22 = bar(22);
  layer.advance({ bars: [...CONFIRMED, bar20], current: bar22, nextBefore: null }, bar22, "live");
  port.listener?.message(structuredClone(tail(1, { conversion: update(22, 3), spanA: set([...range(5, 20), ...range(22, 27)], 3) })));
  layer.flush();
  expect(events).toEqual(["guard", "preserve", "guard"]);

  events.length = 0;
  port.listener?.broken("worker crashed");
  expect(events).toEqual(["preserve"]);
  layer.dispose();
});

test("숨긴 재무지표는 setConfigs와 setFinancials에서 시리즈에 점을 다시 그리지 않는다", () => {
  const rev: IndicatorConfig = { id: "rev", spec: { kind: "revenue" }, panel: "p-rev", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const panels: Panel[] = [{ id: "p-rev", stretch: 0.25 }];
  const f = fixture("Y", [rev], panels);
  const page: FinancialsPage = {
    symbol: "005930",
    period: "Y",
    status: "ready",
    reason: null,
    failure: null,
    corpCode: null,
    fiscalMonth: 12,
    shareClass: null,
    shareClassReason: null,
    lastCheckedAt: null,
    lastAttemptAt: 1_700_000_000,
    disclosureFailure: null,
    refreshVersion: 1,
    disclosureVersion: 0,
    latestCorrections: false,
    progress: { total: 1, completed: 1, failed: 0, pending: 0 },
    series: [
      {
        metric: "revenue",
        points: [
          {
            businessYear: 2024,
            reportCode: "11011",
            priceBucket: Date.parse("2024-01-01T00:00:00+09:00") / 1000,
            period: { kind: "duration", start: "2024-01-01", end: "2024-12-31" },
            status: "available",
            value: 100_000,
            reportedValue: 100_000,
            basis: "CFS",
            currency: "KRW",
            reason: null,
            inputs: [],
          },
        ],
      },
    ],
  };
  f.layer.setFinancials(page);
  expect(f.active[0]!.data).toHaveLength(1);

  f.layer.setConfigs([{ ...rev, visible: false }], panels);
  expect(f.active[0]!.data).toEqual([]);

  f.layer.setFinancials({ ...page, refreshVersion: 2 });
  expect(f.active[0]!.data).toEqual([]);

  f.layer.setConfigs([{ ...rev, visible: true }], panels);
  expect(f.active[0]!.data).toHaveLength(1);
  f.layer.dispose();
});

test("체결강도·체결속도와 외국계 추정 순매수 지표가 분리된 가격축에 그려지고 실시간 갱신된다", async () => {
  const series: FakeSeries[] = [];
  const active: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    series.push(s);
    active.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: (s: FakeSeries) => active.splice(active.indexOf(s), 1),
    panes: () => [],
  };
  const tvConfig: IndicatorConfig = {
    id: "tv1",
    spec: { kind: "tapeVelocity", metric: "tps", showStrength: true },
    panel: "p-tv",
    visible: true,
    style: { colors: ["ind-1", "ind-2"], width: 1 },
  };
  const fbConfig: IndicatorConfig = {
    id: "fb1",
    spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
    panel: "p-fb",
    visible: true,
    style: { colors: ["ind-3", "ind-4"], width: 1 },
  };
  const panels: Panel[] = [
    { id: "p-tv", stretch: 0.25 },
    { id: "p-fb", stretch: 0.25 },
  ];
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "1m",
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => draw(),
    },
    () => ({ chart: 1, post: () => {}, close: () => {} }),
    undefined,
    {
      fetchTapeVelocity: async (symbol, period) => ({
        symbol,
        period,
        state: "ready",
        points: [
          { t: at(0), tps: 2.0, turnoverMillionWon: 50, buyRatioPct: 60, strength: 112.0 },
          { t: at(1), tps: 4.5, turnoverMillionWon: 120, buyRatioPct: 40, strength: 95.5 },
        ],
      }),
      fetchForeignBrokerSeries: async (symbol, period) => ({
        symbol,
        period,
        state: "ready",
        points: [
          { t: at(0), foreignEstNetQty: 1_000, top5ForeignNetQty: 800 },
          { t: at(1), foreignEstNetQty: 2_800, top5ForeignNetQty: 1_500 },
        ],
      }),
    },
  );
  layer.setMicroTarget({ symbol: "005930", period: "1m" }, false);
  layer.setConfigs([tvConfig, fbConfig], panels);
  layer.reset({ bars: [bar(0), bar(1)], current: null, nextBefore: null });
  await Promise.resolve();
  await Promise.resolve();
  layer.flush();

  expect(active).toHaveLength(4);
  expect(active[0]!.data.map((d) => d.value)).toEqual([2.0, 4.5]);
  expect(active[1]!.data.map((d) => d.value)).toEqual([112.0, 95.5]);
  expect(active[1]!.options[0]).toMatchObject({ priceScaleId: "tapeStrength:tv1" });
  expect(active[2]!.data.map((d) => d.value)).toEqual([1_000, 1_800]);
  expect(active[3]!.data.map((d) => d.value)).toEqual([1_000, 2_800]);
  expect(active[2]!.options[0]).toMatchObject({ priceScaleId: "foreignBrokerBar:fb1" });
  expect(active[3]!.options[0]).toMatchObject({ baseValue: 0, filled: false, lineWidth: 1.5 });

  layer.applyLiveTrades("005930", [{ t: at(1) + 20, price: 100_000, qty: 200, venue: "krx", strength: 131.2 }]);
  layer.applyLiveBrokers("005930", {
    t: at(1) + 25,
    buys: [{ code: "044", name: "모건스탠리", qty: 5_000, qtyChange: 100 }],
    sells: [],
    foreignEstNetQty: 3_500,
  });
  layer.flush();

  const rows = layer.rows(at(1));
  expect(rows.find((r) => r.id === "tv1")?.values.map((v) => v.text)).toEqual(["체결속도 4.5/초", "체결강도 131.2%"]);
  expect(rows.find((r) => r.id === "fb1")?.values.map((v) => v.text)).toEqual(["분당 증감 +2,500주", "누적 순매수 +3,500주"]);
  expect(active[1]!.data.at(-1)?.value).toBeCloseTo(131.2, 5);
  expect(active[3]!.data.at(-1)?.value).toBe(3_500);

  const bar2 = bar(2);
  layer.advance({ bars: [bar(0), bar(1), bar2], current: null, nextBefore: null }, bar2, "confirmed");
  layer.applyLiveTrades("005930", [
    { t: at(1) + 45, price: 100_000, qty: 100, venue: "krx", strength: 132.0 },
    { t: at(2) + 10, price: 100_000, qty: 150, venue: "krx", strength: 135.0 },
  ]);
  layer.flush();

  expect(active[0]!.data.map((d) => d.time)).toEqual([toChartTime(at(0)), toChartTime(at(1)), toChartTime(at(2))]);
  expect(active[1]!.data.map((d) => d.time)).toEqual([toChartTime(at(0)), toChartTime(at(1)), toChartTime(at(2))]);
  expect(active[1]!.data.at(-1)?.value).toBeCloseTo(135.0, 5);

  const targets = layer.drawingTargets([
    { top: 0, height: 300 },
    { top: 300, height: 120 },
    { top: 420, height: 120 },
  ]);
  expect(targets.map((t) => ({ key: t.key, indicator: t.indicator, paneIndex: t.paneIndex, bounds: t.bounds, state: t.state }))).toEqual([
    { key: "tv1", indicator: "tapeVelocity", paneIndex: 1, bounds: { top: 300, height: 120 }, state: "shown" },
    { key: "fb1", indicator: "foreignBrokerFlow", paneIndex: 2, bounds: { top: 420, height: 120 }, state: "shown" },
  ]);
  expect(targets[0]!.series).toBe(active[0]);
  expect(targets[0]!.magnet(0)).toEqual([{ value: 2.0, tag: "체결강도 & 체결속도" }]);
  expect(targets[0]!.magnet(1)).toEqual([{ value: active[0]!.data[1]!.value, tag: "체결강도 & 체결속도" }]);
  expect(targets[1]!.series).toBe(active[3]);
  expect(targets[1]!.magnet(1)).toEqual([{ value: 3_500, tag: "외국계 추정 순매수" }]);

  const fbLine: IndicatorConfig = { ...fbConfig, spec: { kind: "foreignBrokerFlow", view: "area", source: "auto", displayMode: "line" }, style: { colors: ["ind-3"], width: 2 } };
  layer.setConfigs([tvConfig, fbLine], panels);
  layer.flush();
  expect(active.at(-1)!.options[0]).toMatchObject({ baseValue: 0, topColor: TOKENS.up, bottomColor: TOKENS.down, lineWidth: 2 });
  expect(layer.rows(at(1)).find((r) => r.id === "fb1")?.values).toEqual([{ text: "누적 순매수 +3,500주", color: TOKENS.up }]);

  layer.dispose();
});

test("drawingTargets는 자체 축을 가진 지표만 paneIndex와 configs 순으로 반환하고 상태와 보조 축 제외를 반영한다", () => {
  const sma: IndicatorConfig = {
    id: "sma-1",
    spec: { kind: "ma", method: "sma", period: 20 },
    panel: "price",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const volOverPrice: IndicatorConfig = {
    id: "vol-price",
    spec: { kind: "volume", maPeriod: null },
    panel: "price",
    visible: true,
    style: { colors: ["ind-2"], width: 1 },
  };
  const macdPane2: IndicatorConfig = {
    id: "macd-2",
    spec: { kind: "macd", fast: 12, slow: 26, signal: 9 },
    panel: "p2",
    visible: true,
    style: { colors: ["ind-1", "ind-2", "ind-3"], width: 1 },
  };
  const rsiPane1First: IndicatorConfig = {
    id: "rsi-1",
    spec: { kind: "rsi", period: 14, signal: null },
    panel: "p1",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const stochPane1Hidden: IndicatorConfig = {
    id: "stoch-1",
    spec: { kind: "stochSlow", k: 14, smooth: 3, d: 3 },
    panel: "p1",
    visible: false,
    style: { colors: ["ind-2", "ind-3"], width: 1 },
  };
  const panels: Panel[] = [
    { id: "p1", stretch: 0.25 },
    { id: "p2", stretch: 0.25, collapsed: true },
  ];
  const f = fixture("1m", [sma, macdPane2, rsiPane1First, volOverPrice, stochPane1Hidden], panels);
  const panes = [
    { top: 0, height: 300 },
    { top: 300, height: 150 },
    { top: 450, height: 30 },
  ];

  const targets = f.layer.drawingTargets(panes);
  expect(targets.map((t) => ({ key: t.key, indicator: t.indicator, scale: t.scale, paneIndex: t.paneIndex, state: t.state, bounds: t.bounds }))).toEqual([
    { key: "vol-price", indicator: "volume", scale: "volume", paneIndex: 0, state: "shown", bounds: { top: 0, height: 300 } },
    { key: "rsi-1", indicator: "rsi", scale: "bound_0_100", paneIndex: 1, state: "shown", bounds: { top: 300, height: 150 } },
    { key: "stoch-1", indicator: "stochSlow", scale: "bound_0_100", paneIndex: 1, state: "hidden", bounds: { top: 300, height: 150 } },
    { key: "macd-2", indicator: "macd", scale: "oscillator_zero", paneIndex: 2, state: "collapsed", bounds: { top: 450, height: 30 } },
  ]);
  expect(targets[1]!.label).toBe("RSI 14");
  expect(targets[1]!.format(52.34)).toBe("52.34");

  f.layer.dispose();
});

test("anchoredVwap과 volumeProfile은 advance 실시간 봉 갱신 후 flush에서 새 봉과 바뀐 값을 반영한다", () => {
  const avwap: IndicatorConfig = {
    id: "av1",
    spec: { kind: "anchoredVwap", priceSource: "close", showBands: false, anchorPreset: "open", anchorTime: null },
    panel: "price",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const vp: IndicatorConfig = {
    id: "vp1",
    spec: { kind: "volumeProfile", mode: "vrvp", bins: 10, showDelta: false, valueAreaPct: 70 },
    panel: "price",
    visible: true,
    style: { colors: ["ind-2"], width: 1 },
  };
  const f = fixture("1m", [avwap, vp], []);
  const attached: { attached?: (param: unknown) => void; detached?: () => void }[] = [];
  const detached: unknown[] = [];
  const requestUpdate = vi.fn();
  const mainSeries = {
    attachPrimitive(primitive: { attached?: (param: unknown) => void; detached?: () => void }) {
      attached.push(primitive);
      primitive.attached?.({ chart: {}, series: mainSeries, requestUpdate });
    },
    detachPrimitive(primitive: { detached?: () => void }) {
      detached.push(primitive);
      primitive.detached?.();
    },
    seriesOrder: () => 0,
    setSeriesOrder() {},
  } as unknown as ISeriesApi<SeriesType, Time>;
  f.layer.attachMainSeries(mainSeries);

  const b0: Bar = { t: at(0), o: 100, h: 100, l: 100, c: 100, v: 10 };
  const b1: Bar = { t: at(1), o: 110, h: 110, l: 110, c: 110, v: 10 };
  f.layer.reset({ bars: [b0, b1], current: null, nextBefore: null });

  expect(f.active).toHaveLength(1);
  expect(attached.length).toBeGreaterThanOrEqual(1);
  const avwapSeries = f.active[0]!;
  expect(avwapSeries.data.map((d) => d.value)).toEqual([100, 105]);
  const initialRow = f.layer.rows(at(1)).find((row) => row.id === "vp1")!;
  expect(initialRow.state).toBe("ok");
  expect(initialRow.values.map((v) => v.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^POC /), expect.stringMatching(/^VAH /), expect.stringMatching(/^VAL /)]));
  const initialPocText = initialRow.values[0]!.text;

  const updatesBeforeLive = requestUpdate.mock.calls.length;
  const b1Live: Bar = { t: at(1), o: 110, h: 130, l: 110, c: 130, v: 30 };
  f.layer.advance({ bars: [b0], current: b1Live, nextBefore: null }, b1Live, "live");
  f.layer.flush();

  expect(avwapSeries.data.map((d) => d.time)).toEqual([toChartTime(at(0)), toChartTime(at(1))]);
  expect(avwapSeries.data[1]!.value).toBeCloseTo((100 * 10 + 130 * 30) / 40, 5);
  expect(requestUpdate.mock.calls.length).toBeGreaterThan(updatesBeforeLive);
  const liveRow = f.layer.rows(at(1)).find((row) => row.id === "vp1")!;
  expect(liveRow.values[0]!.text).not.toBe(initialPocText);

  const updatesBeforeConfirm = requestUpdate.mock.calls.length;
  const b2: Bar = { t: at(2), o: 200, h: 200, l: 200, c: 200, v: 500 };
  f.layer.advance({ bars: [b0, b1Live, b2], current: null, nextBefore: null }, b2, "confirmed");
  expect(requestUpdate.mock.calls.length).toBe(updatesBeforeConfirm);
  f.layer.flush();

  expect(avwapSeries.data.map((d) => d.time)).toEqual([toChartTime(at(0)), toChartTime(at(1)), toChartTime(at(2))]);
  expect(avwapSeries.data[2]!.value).toBeCloseTo((100 * 10 + 130 * 30 + 200 * 500) / 540, 5);
  expect(requestUpdate.mock.calls.length).toBeGreaterThan(updatesBeforeConfirm);
  const confirmedRow = f.layer.rows(at(2)).find((row) => row.id === "vp1")!;
  expect(confirmedRow.values[0]!.text).toBe("POC 195");

  f.layer.dispose();
  expect(detached.length).toBeGreaterThanOrEqual(1);
});

test("anchoredVwap의 anchorPreset='vi'는 setViTimes로 전달된 VI 시각에 앵커링되고 변경·비움에 따라 갱신된다", () => {
  const avwapVi: IndicatorConfig = {
    id: "av-vi",
    spec: { kind: "anchoredVwap", priceSource: "close", showBands: false, anchorPreset: "vi", anchorTime: null },
    panel: "price",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const f = fixture("1m", [avwapVi], []);
  const b0: Bar = { t: at(0), o: 100, h: 100, l: 100, c: 100, v: 10 };
  const b1: Bar = { t: at(1), o: 120, h: 120, l: 120, c: 120, v: 10 };
  const b2: Bar = { t: at(2), o: 140, h: 140, l: 140, c: 140, v: 10 };
  f.layer.reset({ bars: [b0, b1, b2], current: null, nextBefore: null });

  const series = f.active[0]!;
  expect(series.data).toEqual([]);

  f.layer.setViTimes([at(1) - 10]);
  expect(series.data.filter((d) => d.value !== undefined).map((d) => [d.time, d.value])).toEqual([
    [toChartTime(at(1)), 120],
    [toChartTime(at(2)), 130],
  ]);

  f.layer.setViTimes([at(1) - 10, at(2) - 5]);
  expect(series.data.filter((d) => d.value !== undefined).map((d) => [d.time, d.value])).toEqual([
    [toChartTime(at(2)), 140],
  ]);

  f.layer.setViTimes([]);
  expect(series.data).toEqual([]);

  f.layer.dispose();
});

test("B10: 워커가 깨져도 새 차트의 create에서 허브가 워커를 다시 띄워 지표가 계산된다", async () => {
  const workers: { sent: ToWorker[]; w: WorkerLike }[] = [];
  const makeHubWorker = (): WorkerLike => {
    const sent: ToWorker[] = [];
    const w: WorkerLike = { postMessage: (m) => sent.push(m), onmessage: null, onerror: null };
    workers.push({ sent, w });
    return w;
  };
  const open = createHub(makeHubWorker);
  const makeLayer = () => {
    const series: FakeSeries[] = [];
    const chart = {
      addSeries: (_def: unknown, options: object, pane = 0) => {
        const s = new FakeSeries();
        s.pane = pane;
        s.applyOptions(options);
        series.push(s);
        return s;
      },
      addCustomSeries: (_def: unknown, options: object, pane = 0) => {
        const s = new FakeSeries();
        s.pane = pane;
        s.applyOptions(options);
        series.push(s);
        return s;
      },
      removeSeries: () => {},
      panes: () => [],
    };
    const layer = new IndicatorLayer(
      { chart: chart as unknown as IChartApi, tokens: () => TOKENS, isIndex: () => false, period: () => "1m", requestFrame: () => {}, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw() },
      open,
    );
    layer.setConfigs([ICHIMOKU], []);
    return layer;
  };

  const bars = [bar(0, 90), bar(1, 100)];
  const layer1 = makeLayer();
  layer1.reset(history(bars));
  const fatal: FromWorker = { type: "fatal", message: "boom" };
  workers[0]!.w.onmessage?.(new MessageEvent<FromWorker>("message", { data: fatal }));
  expect(layer1.rows(at(1))[0]?.state).toBe("calc");

  const layer2 = makeLayer();
  await Promise.resolve();
  expect(layer2.rows(at(1))[0]?.state).toBe("calc");
  layer2.reset(history(bars));
  expect(workers).toHaveLength(2);
  const createMsg = workers[1]!.sent.find((m) => m.type === "create");
  expect(createMsg).toBeDefined();
  if (createMsg && createMsg.type === "create") {
    const reply: FromWorker = {
      type: "created",
      chart: createMsg.chart,
      results: [{ id: ICHIMOKU.id, gen: createMsg.gen, ok: true, lines: [], draws: [] }],
    };
    workers[1]!.w.onmessage?.(new MessageEvent<FromWorker>("message", { data: reply }));
  }
  expect(layer2.rows(at(1))[0]?.state).toBe("ok");

  layer1.reset(history(bars));
  const createMsg1 = workers[1]!.sent.find((m) => m.type === "create" && m.chart !== (createMsg && createMsg.type === "create" ? createMsg.chart : -1));
  expect(createMsg1).toBeDefined();
  if (createMsg1 && createMsg1.type === "create") {
    const reply1: FromWorker = {
      type: "created",
      chart: createMsg1.chart,
      results: [{ id: ICHIMOKU.id, gen: createMsg1.gen, ok: true, lines: [], draws: [] }],
    };
    workers[1]!.w.onmessage?.(new MessageEvent<FromWorker>("message", { data: reply1 }));
  }
  expect(layer1.rows(at(1))[0]?.state).toBe("ok");

  layer1.dispose();
  layer2.dispose();
});

test("IndicatorLayer.advance는 실시간 틱·확정·새 봉 전환에서 전체 봉 배열을 복사하지 않고 tail preview·confirm과 create fallback을 유지한다", () => {
  const f = fixture("1m", [ICHIMOKU], []);
  const bars = Array.from({ length: 1_000 }, (_, i) => bar(i, 70_000 + i));
  f.layer.reset({ bars, current: null, nextBefore: null });
  f.reply(created(1));

  let fullCopies = 0;
  const origConcat = Array.prototype.concat;
  const origSlice = Array.prototype.slice;
  const concatSpy = vi.spyOn(Array.prototype, "concat").mockImplementation(function (this: unknown[], ...args: unknown[]) {
    if (Array.isArray(this) && this.length >= 1_000) fullCopies++;
    return (origConcat as (...a: unknown[]) => unknown[]).apply(this, args);
  });
  const sliceSpy = vi.spyOn(Array.prototype, "slice").mockImplementation(function (this: unknown[], ...args: unknown[]) {
    if (Array.isArray(this) && this.length >= 1_000) fullCopies++;
    return (origSlice as (...a: unknown[]) => unknown[]).apply(this, args);
  });

  try {
    const startMsgs = f.sent.length;
    for (let i = 1; i <= 180; i++) {
      const live = bar(1_000, 71_000 + i);
      f.layer.advance({ bars, current: live, nextBefore: null }, live, "live");
    }
    const closed = bar(1_000, 71_200);
    const afterClose = [...bars, closed];
    f.layer.advance({ bars: afterClose, current: null, nextBefore: null }, closed, "confirmed");
    const nextBar = bar(1_001, 71_300);
    f.layer.advance({ bars: afterClose, current: nextBar, nextBefore: null }, nextBar, "live");

    expect(fullCopies).toBe(0);
    const barMsgs = f.sent.slice(startMsgs).filter((m): m is Extract<ToWorker, { type: "bar" }> => m.type === "bar");
    expect(barMsgs).toHaveLength(182);
    expect(barMsgs[179]?.kind).toBe("preview");
    expect(barMsgs[180]?.kind).toBe("confirm");
    expect(barMsgs[181]?.kind).toBe("preview");
    expect(f.sent.slice(startMsgs).filter((m) => m.type === "create")).toHaveLength(0);

    const jumped = bar(1_002, 72_000);
    f.layer.advance({ bars: afterClose, current: jumped, nextBefore: null }, jumped, "live");
    expect(f.sent.slice(startMsgs).filter((m) => m.type === "create")).toHaveLength(1);
  } finally {
    concatSpy.mockRestore();
    sliceSpy.mockRestore();
    f.layer.dispose();
  }
});

test("가격 패널 지표는 2개 이상이거나 패널 배치가 가능할 때 끌 수 있고, 순서를 바꾸면 시리즈 재생성 없이 아래 줄이 위에 그려진다", () => {
  const ma5: IndicatorConfig = { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const ma20: IndicatorConfig = { id: "ma20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } };
  const volOverPrice: IndicatorConfig = { ...VOLUME, panel: "price" };

  const f = fixture("1m", [ma5], []);
  const main = new FakeSeries();
  f.layer.attachMainSeries(main as unknown as ISeriesApi<SeriesType, Time>);
  expect(f.layer.rows(null).map((r) => [r.id, r.draggable])).toEqual([["ma5", false]]);

  f.layer.setConfigs([volOverPrice], []);
  expect(f.layer.rows(null).map((r) => [r.id, r.draggable])).toEqual([["volume", true]]);

  f.layer.setConfigs([ma5, ma20], []);
  expect(f.layer.rows(null).map((r) => [r.id, r.draggable])).toEqual([["ma5", true], ["ma20", true]]);
  const [ma5Series, ma20Series] = f.active;
  const createdBefore = f.series.length;
  expect(ma5Series!.order).toBeLessThan(ma20Series!.order!);

  f.layer.setConfigs([ma20, ma5], []);
  expect(f.series).toHaveLength(createdBefore);
  expect(f.active).toEqual([ma5Series, ma20Series]);
  expect(ma20Series!.order).toBeLessThan(ma5Series!.order!);
  f.layer.dispose();
});

test("17번째 지표(--ind-17)는 --ind-1과 같은 색의 점선이고 1~16번째는 실선이다", () => {
  const ind = Object.fromEntries(
    INDICATOR_COLORS.map((token, index) => [token, `#${String((index % 16) + 1).padStart(6, "0")}`]),
  ) as ThemeTokens["ind"];
  const configs: IndicatorConfig[] = INDICATOR_COLORS.slice(0, 17).map((color, index) => ({
    id: `ma-${index + 1}`,
    spec: { kind: "ma", method: "sma", period: index + 5 },
    panel: "price",
    visible: true,
    style: { colors: [color], width: 1 },
  }));
  const f = fixture("1m", [], []);
  f.theme.tokens = { ...TOKENS, ind } as ThemeTokens;
  f.layer.setConfigs(configs, []);

  for (let i = 0; i < 16; i++) {
    expect(optionOf(f.series[i]!, "lineStyle")).toBe("solid");
    expect(optionOf(f.series[i]!, "color")).toBe(ind[INDICATOR_COLORS[i]!]);
  }
  expect(optionOf(f.series[16]!, "lineStyle")).toBe("dashed");
  expect(optionOf(f.series[16]!, "color")).toBe(ind["ind-1"]);
  f.layer.dispose();
});

test("replay future mode keeps known indicator values at t <= dimAfterT identical to hide mode while rendering dimmed future values", () => {
  const maConfig: IndicatorConfig = {
    id: "ma-3",
    spec: { kind: "ma", method: "sma", period: 3 },
    panel: "price",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  };
  const volConfig: IndicatorConfig = {
    id: "vol-1",
    spec: { kind: "volume", maPeriod: null },
    panel: "p-vol",
    visible: true,
    style: { colors: [], width: 1 },
  };
  const panels: Panel[] = [{ id: "p-vol", stretch: 0.25, collapsed: false }];
  const seriesByChart = new Map<number, { listener: PortListener; sent: ToWorker[] }>();
  let nextChart = 0;
  const createdSeries: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    createdSeries.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: () => {},
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "1m",
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => draw(),
    },
    (listener) => {
      const id = ++nextChart;
      const sent: ToWorker[] = [];
      seriesByChart.set(id, { listener, sent });
      return { chart: id, post: (m) => sent.push(m), close: () => {} };
    },
  );
  layer.setConfigs([maConfig, volConfig], panels);

  const knownBars = [bar(0, 100), bar(1, 200), bar(2, 300)];
  const futureBars = [bar(3, 900), bar(4, 1500)];
  const fullBars = [...knownBars, ...futureBars];

  layer.reset({ bars: knownBars, current: null, nextBefore: null });
  const primary = seriesByChart.get(1)!;
  expect(primary.sent.filter((m) => m.type === "create")).toHaveLength(1);
  const primaryCreate = primary.sent.find((m) => m.type === "create")!;
  expect(primaryCreate.type === "create" && primaryCreate.cols.c.length).toBe(3);

  primary.listener.message({
    type: "created",
    chart: 1,
    results: [{
      id: "ma-3",
      gen: 1,
      ok: true,
      lines: [{ id: "ma", shift: 0 }],
      draws: [{ op: "set", points: [{ t: at(2), v: 200 }] }],
    }],
  });

  const hideKnownRow = layer.rows(at(2));

  layer.setReplayFuture({
    fullBars,
    dimAfterT: at(2),
    formingFull: null,
    hasFormingCurrent: false,
  });

  const secondary = seriesByChart.get(2)!;
  expect(secondary).toBeDefined();
  const secondaryCreate = secondary.sent.find((m) => m.type === "create")!;
  expect(secondaryCreate.type === "create" && secondaryCreate.cols.c.length).toBe(5);
  expect(primary.sent.filter((m) => m.type === "create")).toHaveLength(1);

  secondary.listener.message({
    type: "created",
    chart: 2,
    results: [{
      id: "ma-3",
      gen: 1,
      ok: true,
      lines: [{ id: "ma", shift: 0 }],
      draws: [{
        op: "set",
        points: [
          { t: at(2), v: 999 },
          { t: at(3), v: 467 },
          { t: at(4), v: 900 },
        ],
      }],
    }],
  });

  expect(layer.rows(at(2))).toEqual(hideKnownRow);
  expect(layer.rows(at(3))[0]?.values[0]?.text).toBe("467");

  const maSeries = createdSeries[0]!;
  const maAt2 = maSeries.data.find((d) => d.time === toChartTime(at(2)));
  const maAt3 = maSeries.data.find((d) => d.time === toChartTime(at(3))) as Datum & { dim?: true };
  expect(maAt2?.value).toBe(200);
  expect(maAt3?.value).toBe(467);
  expect(maAt3?.dim).toBe(true);

  const volSeries = createdSeries[1]!;
  const volAt3 = volSeries.data.find((d) => d.time === toChartTime(at(3))) as Datum & { color?: string };
  expect(volAt3?.color).toBe(TOKENS.candleUpVolDim);
  expect(optionOf(volSeries, "lastValueVisible")).toBe(false);

  layer.setReplayFuture(null);
  expect(optionOf(volSeries, "lastValueVisible")).toBe(false);
  layer.dispose();
});

test("replay future mode keeps strictly ascending timestamps and aligned cloud dim boundary for shifted Ichimoku lines", () => {
  const ports = new Map<number, { listener: PortListener; sent: ToWorker[] }>();
  let nextChart = 0;
  const createdSeries: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const s = new FakeSeries();
    s.pane = pane;
    s.applyOptions(options);
    createdSeries.push(s);
    return s;
  };
  const chart = {
    addSeries: add,
    addCustomSeries: add,
    removeSeries: () => {},
    panes: () => [],
  };
  const layer = new IndicatorLayer(
    {
      chart: chart as unknown as IChartApi,
      tokens: () => TOKENS,
      isIndex: () => false,
      period: () => "1m",
      requestFrame: () => {},
      axisFormatted: () => {},
      axisCoordinates: () => [],
      axisFailed: () => {},
      guard: (draw) => draw(),
    },
    (listener) => {
      const id = ++nextChart;
      const sent: ToWorker[] = [];
      ports.set(id, { listener, sent });
      return { chart: id, post: (m) => sent.push(m), close: () => {} };
    },
  );
  layer.setConfigs([ICHIMOKU], []);

  const knownBars = range(0, 19).map((m) => bar(m));
  const fullBars = range(0, 29).map((m) => bar(m));
  layer.reset({ bars: knownBars, current: null, nextBefore: null });

  const primary = ports.get(1)!;
  primary.listener.message(created(1));

  layer.setReplayFuture({
    fullBars,
    dimAfterT: at(19),
    formingFull: null,
    hasFormingCurrent: false,
  });

  const secondary = ports.get(2)!;
  expect(secondary).toBeDefined();
  secondary.listener.message({
    type: "created",
    chart: 2,
    results: [{
      id: ICHIMOKU.id,
      gen: 1,
      ok: true,
      lines: LINES.map((id) => ({ id, shift: SHIFTS[id] })),
      draws: inLineOrder({
        conversion: set(range(0, 29), 2),
        base: set(range(0, 29), 2),
        spanA: set(range(5, 34), 2),
        spanB: set(range(5, 34), 2),
        lagging: set(range(0, 24), 2),
      }),
    }],
  });

  const assertStrictlyAscending = (rows: readonly Datum[]) => {
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]!.time).toBeGreaterThan(rows[i - 1]!.time);
    }
  };

  for (let i = 0; i < LINES.length; i++) {
    assertStrictlyAscending(createdSeries[i]!.data);
  }

  const spanA = createdSeries[LINES.indexOf("spanA")]!;
  const spanB = createdSeries[LINES.indexOf("spanB")]!;
  const lagging = createdSeries[LINES.indexOf("lagging")]!;
  const cloud = createdSeries[LINES.length]!;

  assertStrictlyAscending(cloud.data);

  const spanAReal = spanA.data.filter((d) => d.value !== undefined) as (Datum & { dim?: true })[];
  expect(spanAReal.map((d) => d.time)).toEqual(range(5, 34).map((m) => toChartTime(at(m))));
  expect(spanAReal.find((d) => d.time === toChartTime(at(24)))?.dim).toBeUndefined();
  expect(spanAReal.find((d) => d.time === toChartTime(at(24)))?.value).toBe(1);
  expect(spanAReal.find((d) => d.time === toChartTime(at(25)))?.dim).toBe(true);
  expect(spanAReal.find((d) => d.time === toChartTime(at(25)))?.value).toBe(2);

  const spanBReal = spanB.data.filter((d) => d.value !== undefined) as (Datum & { dim?: true })[];
  expect(spanBReal.map((d) => d.time)).toEqual(range(5, 34).map((m) => toChartTime(at(m))));

  const laggingReal = lagging.data.filter((d) => d.value !== undefined) as (Datum & { dim?: true })[];
  expect(laggingReal.map((d) => d.time)).toEqual(range(0, 24).map((m) => toChartTime(at(m))));
  expect(laggingReal.find((d) => d.time === toChartTime(at(14)))?.dim).toBeUndefined();
  expect(laggingReal.find((d) => d.time === toChartTime(at(15)))?.dim).toBe(true);

  expect(optionOf(cloud, "dimAfterTime")).toBe(toChartTime(at(24)));

  layer.setReplayFuture(null);
  expect(optionOf(cloud, "dimAfterTime")).toBeUndefined();
  layer.dispose();
});

const avwapFixture = (anchorPreset: "open" | "high") => {
  const f = fixture("1m", [{ id: "av1", spec: { kind: "anchoredVwap", priceSource: "close", showBands: true, anchorPreset, anchorTime: null }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }]);
  f.layer.reset(history(CONFIRMED));
  f.layer.flush();
  f.layer.priceLegendValues();
  return f;
};

const redrawnFromScratch = (anchorPreset: "open" | "high", h: History) => {
  const f = avwapFixture(anchorPreset);
  f.layer.reset(h);
  f.layer.flush();
  return { data: f.active.map((s) => s.data), legend: f.layer.priceLegendValues() };
};

test("기준점 VWAP은 실시간 봉마다 선 전체를 다시 넣지 않고 처음부터 그린 것과 같은 선과 범례 값을 보인다", () => {
  const f = avwapFixture("open");
  const setsBefore = f.active.map((s) => s.setDataCalls);
  const live = bar(20, 131);
  const moved = { ...bar(20, 137), v: 4000 };
  const next = bar(21, 90);
  f.layer.advance(history(CONFIRMED, live), live, "live");
  f.layer.flush();
  f.layer.advance(history(CONFIRMED, moved), moved, "live");
  f.layer.advance(history([...CONFIRMED, moved], next), next, "live");
  f.layer.flush();

  expect(f.active.map((s) => s.setDataCalls)).toEqual(setsBefore);
  expect(f.series.flatMap((s) => s.rejected)).toEqual([]);
  const expected = redrawnFromScratch("open", history([...CONFIRMED, moved], next));
  expect(f.active.map((s) => s.data)).toEqual(expected.data);
  expect(f.layer.priceLegendValues()).toEqual(expected.legend);
});

test("실시간 봉이 기준점 VWAP의 기준점을 옮기면 선 전체를 다시 그린다", () => {
  const f = avwapFixture("high");
  const peak: Bar = { ...bar(20, 150), h: 500 };
  f.layer.advance(history(CONFIRMED, peak), peak, "live");
  f.layer.flush();

  const expected = redrawnFromScratch("high", history(CONFIRMED, peak));
  expect(f.active.map((s) => s.data)).toEqual(expected.data);
  expect(f.active[0]!.data.filter((d) => d.value !== undefined)).toHaveLength(1);
});

test("% 축이 아니면 과거 페이지를 붙일 때 가격 지표 선을 새 세대 응답에서 한 번만 다시 그린다", () => {
  const f = fixture("1m", [ICHIMOKU], [], false, () => false);
  f.layer.reset(history(CONFIRMED));
  f.reply(created(1));
  f.layer.flush();
  const before = perLine((id) => f.line(id).setDataCalls);

  f.layer.prepend(history([...OLDER, ...CONFIRMED]));
  expect(perLine((id) => f.line(id).setDataCalls)).toEqual(before);
  f.reply(created(latestCreate(f).gen, EXTENDED));
  f.layer.flush();

  expect(perLine((id) => f.line(id).setDataCalls - before[id])).toEqual(perLine(() => 1));
  expect(realPoints(f)).toEqual(expectedPoints(EXTENDED));
});

test("프로그램 매매 선은 실시간 값과 새 봉마다 전체를 다시 넣지 않고 전체를 다시 넣은 것과 같은 점을 보인다", async () => {
  const program: IndicatorConfig = { id: "prog", spec: { kind: "programFlow", view: "area", displayMode: "both", aggregation: "cumulative", unit: "eok", showShare: false }, panel: "p", visible: true, style: { colors: ["ind-1", "ind-2"], width: 1 } };
  const panels: Panel[] = [{ id: "p", stretch: 0.25 }];
  const f = fixture("1m", [program], panels, false, undefined, {
    fetchProgramSeries: async (symbol, period) => ({
      symbol,
      period,
      state: "ready",
      points: CONFIRMED.map((b, i) => ({ t: b.t, netBuyAmountMillionWon: 100 * (i + 1), netBuyQty: 10 * i, buyAmountMillionWon: 300, sellAmountMillionWon: 100, programSharePct: 25 })),
    }),
  });
  f.layer.setMicroTarget({ symbol: "005930", period: "1m" }, true);
  f.layer.reset(history(CONFIRMED));
  await Promise.resolve();
  await Promise.resolve();
  f.layer.flush();
  const pushProgram = (t: UnixSeconds, netAmount: number) =>
    f.layer.applyLiveProgram("005930", { t, price: 70_200, sellQty: 100, sellAmount: 100, buyQty: 400, buyAmount: 450, netQty: 3000, netQtyChange: 500, netAmount, netAmountChange: 150 });
  const setsBefore = f.active.map((s) => s.setDataCalls);
  const drawnBefore = f.active.map((s) => [...s.data]);

  expect(pushProgram(at(19) + 10, 2500)).toBe(true);
  f.layer.flush();
  const next = bar(20);
  f.layer.advance(history(CONFIRMED, next), next, "live");
  expect(pushProgram(at(20) + 5, 2900)).toBe(true);
  f.layer.flush();

  expect(f.active.map((s) => s.setDataCalls)).toEqual(setsBefore);
  expect(f.series.flatMap((s) => s.rejected)).toEqual([]);
  const updated = f.active.map((s) => s.data.map((d) => ({ ...d })));
  expect(updated).not.toEqual(drawnBefore);
  expect(updated.every((rows) => rows.at(-1)?.time === toChartTime(at(20)))).toBe(true);
  f.layer.setConfigs([{ ...program, style: { ...program.style, width: 2 } }], panels);
  f.layer.flush();
  expect(f.active.every((s, i) => s.setDataCalls > setsBefore[i]!)).toBe(true);
  expect(f.active.map((s) => s.data)).toEqual(updated);
  f.layer.dispose();
});

function customConfig(plots: readonly { label: string; tone?: "candle" | "sign" | "none"; view?: "line" | "bar"; ownScale?: boolean }[], extra: { series?: string[]; frames?: string[]; styles?: NonNullable<IndicatorConfig["style"]["plots"]> } = {}): IndicatorConfig {
  return {
    id: "mine",
    spec: {
      kind: "custom",
      indicatorId: "doc",
      params: {},
      definition: {
        name: "내 힘",
        source: "plot(close, \"힘\")",
        params: [{ id: 0, name: "n", label: "기간", value: 20, low: 2, high: 200, step: null, at: { line: 1, col: 1, endLine: 1, endCol: 1 } }],
        plots: plots.map(({ label, tone = "none", view = "line", ownScale = false }) => ({ label, shift: 0, ownScale, scale: "other" as const, tone, view, colored: false, at: { line: 1, col: 1, endLine: 1, endCol: 1 } })),
        marks: [],
        fills: [],
        paints: [],
        numbers: [],
        alerts: [],
        series: extra.series ?? ["close"],
        frames: extra.frames ?? [],
        symbols: [],
        place: "own",
        cloud: null,
      },
    },
    panel: "p",
    visible: true,
    style: { colors: plots.map(() => "ind-1" as const), width: 1, ...(extra.styles ? { plots: extra.styles } : {}) },
  } as unknown as IndicatorConfig;
}

const CUSTOM_PANELS: Panel[] = [{ id: "p", stretch: 0.25 }];
const customCreated = (gen: number, lines: readonly { label: string; draw: LineDraw }[]): Exclude<FromWorker, { type: "fatal" }> => ({
  type: "created",
  chart: 1,
  results: [{ id: "mine", gen, ok: true, lines: lines.map(({ label }) => ({ id: `plot:${label}` as const, shift: 0 })), draws: lines.map(({ draw }) => draw) }],
});

test("내 지표는 선마다 이름과 값을 범례에 보이고, 색을 고르지 않은 음수 막대는 부호 색을 쓰며 숨긴 선은 빼고 그린다", () => {
  const config = customConfig([{ label: "힘" }, { label: "차이", view: "bar" }, { label: "보조" }], { styles: { 보조: { view: "hidden" } } });
  const f = fixture("1m", [config], CUSTOM_PANELS);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(customCreated(1, [
    { label: "힘", draw: set(range(0, 19), 3) },
    { label: "차이", draw: { op: "set", points: [{ t: at(18), v: 2 }, { t: at(19), v: -2 }] } },
    { label: "보조", draw: set(range(0, 19), 7) },
  ]));
  f.layer.flush();

  const row = f.layer.rows(at(19))[0]!;
  expect(row.name).toBe("내 힘 20");
  expect(row.tokens).toEqual([{ key: "n", text: "20" }]);
  expect(row.values.map((value) => value.text)).toEqual(["힘 3", "차이 −2"]);
  const [, bars, hidden] = f.active;
  expect(bars!.data.map((point) => point.color)).toEqual([withAlpha(TOKENS.up, DEFAULT_FLOW_BAR_OPACITY), withAlpha(TOKENS.down, DEFAULT_FLOW_BAR_OPACITY)]);
  expect(Object.assign({}, ...hidden!.options)).toMatchObject({ visible: false });
});

test("내 지표의 코드를 고쳐 선이 늘어도 다시 계산한 값이 오기 전까지 있던 선의 점을 그대로 보인다", () => {
  const f = fixture("1m", [customConfig([{ label: "힘" }])], CUSTOM_PANELS);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(customCreated(1, [{ label: "힘", draw: set(range(0, 19), 3) }]));
  f.layer.flush();
  const before = f.active[0]!.data;

  f.layer.setConfigs([customConfig([{ label: "새 선" }, { label: "힘" }])], CUSTOM_PANELS);

  expect(f.active.map((series) => series.data)).toContainEqual(before);
  const create = f.sent.filter((m) => m.type === "create").at(-1);
  expect(create?.type === "create" && create.engines.map((engine) => "script" in engine && engine.script.lines.map((line) => line.id))).toEqual([["plot:새 선", "plot:힘"]]);
});

test("눈금을 따로 쓰는 순매수 막대는 누적 선과 0선을 맞추고, 누적 선은 부호로 색이 갈린다", () => {
  const config = customConfig([{ label: "순매수", tone: "sign", view: "bar", ownScale: true }, { label: "누적", tone: "sign" }, { label: "비중", ownScale: true }]);
  const f = fixture("1m", [config], CUSTOM_PANELS);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(customCreated(1, [
    { label: "순매수", draw: { op: "set", points: [{ t: at(18), v: 2 }, { t: at(19), v: -1 }] } },
    { label: "누적", draw: { op: "set", points: [{ t: at(18), v: 100 }, { t: at(19), v: 300 }] } },
    { label: "비중", draw: set(range(0, 19), 20) },
  ]));
  f.layer.flush();

  const [bars, total, share] = f.active.map((series) => Object.assign({}, ...series.options) as { priceScaleId?: string; topColor?: string; bottomColor?: string; filled?: boolean; autoscaleInfoProvider?: (base: () => unknown) => { priceRange: { minValue: number; maxValue: number } } });
  expect([bars!.priceScaleId, total!.priceScaleId, share!.priceScaleId]).toEqual(["custom:mine:plot:순매수", undefined, "custom:mine:plot:비중"]);
  expect([total!.topColor, total!.bottomColor, total!.filled]).toEqual([TOKENS.up, TOKENS.down, false]);
  const zeroAt = (options: typeof bars) => {
    const { minValue, maxValue } = options!.autoscaleInfoProvider!(() => ({ priceRange: { minValue: 0, maxValue: 1 } })).priceRange;
    return -minValue / (maxValue - minValue);
  };
  expect(zeroAt(bars)).toBeGreaterThan(0);
  expect(zeroAt(bars)).toBeCloseTo(zeroAt(total), 10);
});

test("프로그램 자료가 늦게 와도 내 지표가 봉마다 원 단위 값을 받고, 실시간 값은 진행 중 봉에 이어진다", async () => {
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => (arrive = resolve));
  const config = customConfig([{ label: "프로그램" }], { series: ["program_net"] });
  const f = fixture("1m", [config], CUSTOM_PANELS, false, undefined, {
    fetchProgramSeries: async (symbol, period) => {
      await gate;
      return { symbol, period, state: "ready", points: CONFIRMED.map((b, i) => ({ t: b.t, netBuyAmountMillionWon: 100 * (i + 1), netBuyQty: 10 * i, buyAmountMillionWon: 300, sellAmountMillionWon: 100, programSharePct: 25 })) };
    },
  });
  f.layer.setMicroTarget({ symbol: "005930", period: "1m" }, true);
  f.layer.reset(history(CONFIRMED));
  const creates = () => f.sent.filter((m) => m.type === "create");
  expect(creates().at(-1)?.type === "create" && creates().length).toBeGreaterThan(0);
  const first = creates().at(-1)! as Extract<ToWorker, { type: "create" }>;
  expect(Array.from(first.materials!.cols.program_net!).every(Number.isNaN)).toBe(true);

  arrive();
  await vi.waitFor(() => expect(creates().length).toBeGreaterThan(1));
  const late = creates().at(-1)! as Extract<ToWorker, { type: "create" }>;
  expect(Array.from(late.materials!.cols.program_net!).slice(1, 4)).toEqual([1e8, 1e8, 1e8]);

  const next = bar(20);
  f.layer.advance(history(CONFIRMED, next), next, "live");
  expect(f.layer.applyLiveProgram("005930", { t: (at(20) + 5) as UnixSeconds, price: 70_200, sellQty: 100, sellAmount: 100, buyQty: 400, buyAmount: 450, netQty: 3000, netQtyChange: 500, netAmount: 2500, netAmountChange: 150 })).toBe(true);
  expect(f.sent.at(-1)).toMatchObject({ type: "bar", kind: "preview", materials: { program_net: 500 * 1e6 } });
  f.layer.dispose();
});

const optionsOf = (series: FakeSeries) => Object.assign({}, ...series.options) as Record<string, unknown>;

const cloudable = (cloud: [number, number] | null): IndicatorConfig => {
  const config = customConfig([{ label: "위" }, { label: "아래" }]);
  const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
  return { ...config, panel: "price", spec: { ...spec, definition: { ...spec.definition!, place: "price", cloud } } };
};

test("내 지표의 선 이름은 그대로 두고 식만 구름 두 개로 바꾸면 구름이 바로 그려진다", () => {
  const f = fixture("1m", [cloudable(null)]);
  expect(f.active).toHaveLength(2);

  f.layer.setConfigs([cloudable([0, 1])], []);

  expect(f.active).toHaveLength(3);
});

test("내 지표는 1과 5 사이의 소수 굵기와 점선을 그대로 그린다", () => {
  const f = fixture("1m", [customConfig([{ label: "힘" }], { styles: { 힘: { width: 1.6, dash: "dotted" } } })], CUSTOM_PANELS);
  expect(optionsOf(f.active[0]!)).toMatchObject({ lineWidth: 1.6, lineStyle: "dotted" });
});

test("기본 지표는 선마다 고른 굵기와 모양으로 그리고, 고르지 않은 선은 원래 굵기를 쓴다", () => {
  const f = fixture("1m", [{ ...ICHIMOKU, style: { colors: ["ind-1"], width: 1, lines: { base: { width: 5, dash: "dotted" }, lagging: { dash: "solid" } } } }]);
  expect(LINES.map((_, i) => [optionsOf(f.active[i]!).lineWidth, optionsOf(f.active[i]!).lineStyle])).toEqual([[1.6, "solid"], [5, "dotted"], [1, "solid"], [1, "solid"], [1.2, "solid"]]);
  f.layer.dispose();
});

test("끈 선은 차트에서 숨고 안내선은 남은 선으로 옮겨 간다", () => {
  const stoch: IndicatorConfig = { id: "stoch", spec: { kind: "stochSlow", k: 14, d: 3, smooth: 3 }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const f = fixture("1m", [stoch], CUSTOM_PANELS.map((panel) => ({ ...panel, id: "p" })));
  const seen = () => f.active.map((series) => [optionsOf(series).visible, series.priceLines]);
  expect(seen()).toEqual([[true, 2], [true, 0]]);

  f.layer.setConfigs([{ ...stoch, style: { ...stoch.style, lines: { k: { hidden: true } } } }], CUSTOM_PANELS.map((panel) => ({ ...panel, id: "p" })));

  expect(seen()).toEqual([[false, 0], [true, 2]]);
  f.layer.dispose();
});

test("내 지표의 안내선 색은 기본 지표의 안내선과 같은 옅은 색이다", () => {
  const config = customConfig([{ label: "70" }]);
  const f = fixture("1m", [{ ...config, style: { ...config.style, colors: ["line"] } }], CUSTOM_PANELS);
  expect(optionsOf(f.active[0]!)).toMatchObject({ color: TOKENS.line });
});

test("내 지표의 막대는 그 선에 정한 진하기로 그린다", () => {
  const config = customConfig([{ label: "차이", view: "bar" }]);
  const f = fixture("1m", [{ ...config, style: { ...config.style, barOpacity: 0.32 } }], CUSTOM_PANELS);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(customCreated(1, [{ label: "차이", draw: { op: "set", points: [{ t: at(18), v: 2 }, { t: at(19), v: -2 }] } }]));
  f.layer.flush();
  expect(f.active[0]!.data.map((point) => point.color)).toEqual([withAlpha(TOKENS.up, 0.32), withAlpha(TOKENS.down, 0.32)]);
});

test("지수·긴 봉·VI를 쓰지 않는 차트는 요청이 없고 쓰는 차트만 각각 받는다", async () => {
  const requests = async (series: string[], frames: string[] = []) => {
    const fetchPage = vi.fn<NonNullable<MaterialFeedDeps["fetchPage"]>>(() => Promise.resolve({ symbol: "005930", venue: "krx", period: "1m", bars: CONFIRMED, current: null, nextBefore: null, seq: 0 }));
    const fetchVi = vi.fn(() => Promise.resolve({ code: "005930", covered: [], days: [] }));
    const f = fixture("1m", [customConfig([{ label: "값" }], { series, frames })], CUSTOM_PANELS, false, undefined, {}, { fetchPage, fetchVi });
    f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.layer.dispose();
    return { bars: fetchPage.mock.calls.map(([q]) => `${q.symbol} ${q.period}`), vi: fetchVi.mock.calls.length };
  };
  expect(await requests(["close", "session"])).toEqual({ bars: [], vi: 0 });
  expect(await requests(["kospi"])).toEqual({ bars: ["IDX:001 1m"], vi: 0 });
  expect(await requests(["close"], ["1D"])).toEqual({ bars: ["005930 D"], vi: 0 });
  expect(await requests(["vi_count"])).toEqual({ bars: [], vi: 1 });
});

test("색·표시·채움 열은 선이 아닌 결과 열로 들고 있는다", () => {
  const config = customConfig([{ label: "힘" }]);
  const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
  const at = { line: 1, col: 1, endLine: 1, endCol: 1 };
  const marked = { ...config, spec: { ...spec, definition: { ...spec.definition!, marks: [{ label: "돌파", side: "above" as const, at }], fills: [{ label: "구름", scale: "price" as const, at }] } } };
  const f = fixture("1m", [marked], CUSTOM_PANELS);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  expect(latestCreate(f).engines.map((engine) => ("script" in engine ? engine.script.lines.map((line) => [line.id, line.column]) : []))).toEqual([[["plot:힘", 0], ["mark:돌파", 1], ["fill:구름:a", 2], ["fill:구름:b", 3]]]);
  f.reply(customCreated(1, [{ label: "힘", draw: set(range(0, 19), 3) }]));
  const message = customCreated(1, [{ label: "힘", draw: set(range(0, 19), 3) }]) as Extract<FromWorker, { type: "created" }>;
  const result = message.results[0] as Extract<(typeof message.results)[number], { ok: true }>;
  const extra = (id: OutputId, v: number) => ({ line: { id, shift: 0 }, draw: set(range(0, 19), v) });
  const extras = [extra("mark:돌파", 1), extra("fill:구름:a", 8), extra("fill:구름:b", 6)];
  f.reply({ ...message, results: [{ ...result, lines: [...(result as { lines: LineInfo[] }).lines, ...extras.map((one) => one.line)], draws: [...result.draws, ...extras.map((one) => one.draw)] }] } as Extract<FromWorker, { type: "created" }>);
  const outputs = f.layer.outputPoints("mine");
  expect([...outputs.keys()]).toEqual(["mark:돌파", "fill:구름:a", "fill:구름:b"]);
  expect([...outputs.values()].map((points) => points.at(-1)?.v)).toEqual([1, 8, 6]);
  expect(f.active).toHaveLength(1);
});

const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };

function signalConfig(shown: { plots?: readonly { label: string; colored?: boolean; view?: "line" | "bar" }[]; marks?: readonly { label: string; side: "above" | "below" }[]; fills?: readonly string[]; styles?: NonNullable<IndicatorConfig["style"]["plots"]>; visible?: boolean; panel?: string }): IndicatorConfig {
  const config = customConfig(shown.plots ?? [], { styles: shown.styles ?? {} });
  const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
  return {
    ...config,
    panel: shown.panel ?? "price",
    visible: shown.visible ?? true,
    spec: {
      ...spec,
      definition: {
        ...spec.definition!,
        plots: spec.definition!.plots.map((plot, i) => ({ ...plot, colored: shown.plots![i]!.colored ?? false })),
        marks: (shown.marks ?? []).map((mark) => ({ ...mark, at: SPAN })),
        fills: (shown.fills ?? []).map((label) => ({ label, scale: "price" as const, at: SPAN })),
        place: "price",
      },
    },
  };
}

interface Painted {
  text: string[];
  triangles: { color: string; apex: number }[];
}

class FakeMain extends FakeSeries {
  readonly primitives: ISeriesPrimitive<Time>[] = [];

  override attachPrimitive(primitive?: ISeriesPrimitive<Time>) {
    if (!primitive) return;
    this.primitives.push(primitive);
    primitive.attached?.({
      chart: { timeScale: () => ({ timeToCoordinate: (time: number) => (time - toChartTime(at(0))) / 6, options: () => ({ barSpacing: 10 }) }), panes: () => [{ getHeight: () => 400 }] },
      series: { priceToCoordinate: (price: number) => 200 - price },
      requestUpdate: () => {},
    } as never);
  }
  override detachPrimitive(primitive?: ISeriesPrimitive<Time>) {
    const found = this.primitives.indexOf(primitive!);
    if (found >= 0) this.primitives.splice(found, 1)[0]!.detached?.();
  }
  paint(): Painted {
    const painted: Painted = { text: [], triangles: [] };
    let color = "";
    let apex = 0;
    const context = {
      save() {}, restore() {}, beginPath() {}, closePath() {}, strokeText() {}, lineTo() {},
      moveTo: (_x: number, y: number) => (apex = y),
      fill: () => painted.triangles.push({ color, apex }),
      fillText: (text: string) => painted.text.push(text),
      measureText: (text: string) => ({ width: text.length * 10 }),
      set fillStyle(value: string) {
        color = value;
      },
    };
    const target = { useMediaCoordinateSpace: (draw: (scope: unknown) => void) => draw({ context, mediaSize: { width: 800, height: 400 } }) };
    for (const primitive of this.primitives) {
      if (!primitive.autoscaleInfo) continue;
      primitive.updateAllViews?.();
      for (const view of primitive.paneViews?.() ?? []) view.renderer()?.draw(target as never);
    }
    return painted;
  }
}

const outputsReply = (gen: number, lines: readonly { id: string; draw: LineDraw }[]): Exclude<FromWorker, { type: "fatal" }> => ({
  type: "created",
  chart: 1,
  results: [{ id: "mine", gen, ok: true, lines: lines.map(({ id }) => ({ id: id as LineInfo["id"], shift: 0 })), draws: lines.map(({ draw }) => draw) }],
});

const points = (values: readonly (readonly [number, number])[], up?: boolean): LineDraw => ({ op: "set", points: values.map(([minute, v]) => ({ t: at(minute), v, ...(up === undefined ? {} : { up }) })) });

async function signalFixture(config: IndicatorConfig, lines: readonly { id: string; draw: LineDraw }[], bars = CONFIRMED) {
  const f = fixture("1m", [config]);
  const main = new FakeMain();
  f.layer.attachMainSeries(Object.assign(main, { options: () => ({ priceFormat: { type: "price" } }) }) as unknown as ISeriesApi<SeriesType, Time>);
  f.layer.reset({ bars, current: null, nextBefore: null });
  f.reply(outputsReply(1, lines));
  f.layer.flush();
  await vi.dynamicImportSettled();
  f.layer.flush();
  return { ...f, main };
}

test("표시만 있는 지표는 패널을 만들지 않고 참인 봉에 이름을 찍으며, 숨기거나 지우면 남는 그림이 없다", async () => {
  const marks = [{ label: "돌파", side: "below" as const }, { label: "이탈", side: "above" as const }];
  const lines = [{ id: "mark:돌파", draw: points([[2, 1], [3, 0], [12, 1]]) }, { id: "mark:이탈", draw: points([[18, 1]]) }];
  const config = signalConfig({ marks });
  const f = await signalFixture(config, lines);

  expect(f.active).toHaveLength(0);
  expect(f.layer.rows(at(19)).map((row) => [row.name, row.values])).toEqual([["내 힘 20", []]]);
  expect(f.main.paint().text).toEqual(["돌파", "돌파", "이탈"]);
  const [first, , above] = f.main.paint().triangles;
  expect([first!.color, first!.apex > 200 - 90, above!.apex < 200 - 110]).toEqual([TOKENS.text2, true, true]);

  const hidden = { ...config, style: { ...config.style, plots: { 이탈: { view: "hidden" as const } } } };
  f.layer.setConfigs([hidden], []);
  f.layer.flush();
  expect(f.main.paint().text).toEqual(["돌파", "돌파"]);

  f.layer.setConfigs([{ ...hidden, visible: false }], []);
  f.layer.flush();
  expect(f.main.paint()).toEqual({ text: [], triangles: [] });

  f.layer.setConfigs([], []);
  f.layer.flush();
  expect(f.main.paint().triangles).toEqual([]);
  f.layer.dispose();
});

test("한 봉에 겹친 표시는 바깥으로 쌓고, 옆 봉과 겹치는 이름만 숨긴다", async () => {
  const config = signalConfig({ marks: [{ label: "가", side: "below" }, { label: "나", side: "below" }] });
  const f = await signalFixture(config, [{ id: "mark:가", draw: points([[5, 1], [6, 1]]) }, { id: "mark:나", draw: points([[5, 1]]) }]);
  const painted = f.main.paint();

  expect(painted.triangles).toHaveLength(3);
  expect(painted.text).toEqual(["나"]);
  const apexes = painted.triangles.map((triangle) => triangle.apex);
  expect(apexes[2]! - apexes[0]!).toBeGreaterThan(6);
  f.layer.dispose();
});

test("채움은 값이 빈 구간을 잇지 않고, 고른 색과 실시간 값을 따르며, 지우면 시리즈가 남지 않는다", async () => {
  const lines = (a: readonly (readonly [number, number])[]) => [{ id: "fill:구름:a", draw: points(a) }, { id: "fill:구름:b", draw: points(a.map(([m]) => [m, 100] as const)) }];
  const config = signalConfig({ fills: ["구름"] });
  const styled = (plots: NonNullable<IndicatorConfig["style"]["plots"]>) => ({ ...config, style: { ...config.style, plots } });
  const f = await signalFixture(config, lines([[1, 101], [2, 102], [4, 104]]));
  const [cloud] = f.active;
  const spans = () => cloud!.data.map((row) => (row as { spanA?: number }).spanA);

  expect(spans().slice(0, 6)).toEqual([undefined, 101, 102, undefined, 104, undefined]);
  expect(cloud!.data.map((row) => row.base)).toEqual(CONFIRMED.map((b) => b.c));
  expect(optionsOf(cloud!)).toMatchObject({ bullColor: TOKENS.up, bearColor: TOKENS.down });

  f.reply({ type: "tail", chart: 1, results: [{ id: "mine", gen: 1, ok: true, draws: [{ op: "update", point: { t: at(19), v: 130 } }, { op: "update", point: { t: at(19), v: 100 } }] }] });
  f.layer.flush();
  expect(spans().at(-1)).toBe(130);

  f.layer.setConfigs([styled({ 구름: { color: "ind-1" } })], []);
  f.layer.flush();
  expect(f.active).toHaveLength(1);
  expect(optionsOf(f.active[0]!)).toMatchObject({ bullColor: TOKENS.ind["ind-1"], bearColor: TOKENS.ind["ind-1"] });

  f.layer.setConfigs([styled({ 구름: { view: "hidden" } })], []);
  f.layer.flush();
  expect(f.active).toHaveLength(0);
  f.layer.dispose();
});

test("리플레이 미래 구간의 표시와 채움은 흐리게 그린다", async () => {
  const config = signalConfig({ marks: [{ label: "돌파", side: "below" }], fills: ["구름"] });
  const lines = [
    { id: "mark:돌파", draw: points([[5, 1], [15, 1]]) },
    { id: "fill:구름:a", draw: points(range(0, 19).map((m) => [m, 101] as const)) },
    { id: "fill:구름:b", draw: points(range(0, 19).map((m) => [m, 100] as const)) },
  ];
  const f = await signalFixture(config, lines, CONFIRMED.slice(0, 11));
  const tokens = { ...TOKENS, text2: "#AAB0B8" };
  f.theme.tokens = tokens;
  f.layer.setReplayFuture({ fullBars: CONFIRMED, dimAfterT: at(10), formingFull: null, hasFormingCurrent: false });
  f.reply(outputsReply(1, lines));
  f.layer.flush();

  const [past, future] = f.main.paint().triangles;
  expect(past!.color).toBe(tokens.text2);
  expect(future!.color).toBe(mixOpaqueHex(tokens.text2, tokens.chartBg, SERIES_DIM_MIX));
  expect(f.active).toHaveLength(1);
  expect(optionsOf(f.active[0]!)).toMatchObject({ dimAfterTime: toChartTime(at(10)) });
  f.layer.dispose();
});

test("색 조건이 있는 선은 참이면 상승 색·거짓이면 하락 색이고, 고른 색은 참에 쓴다", () => {
  const colored = (styles: NonNullable<IndicatorConfig["style"]["plots"]> = {}) => signalConfig({ plots: [{ label: "선" }, { label: "막대", view: "bar" }], styles });
  const config = colored();
  const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
  const toned = (base: IndicatorConfig): IndicatorConfig => ({ ...base, spec: { ...spec, definition: { ...spec.definition!, plots: spec.definition!.plots.map((plot, i) => ({ ...plot, view: i === 0 ? "line" as const : "bar" as const, colored: true })) } } });
  const f = fixture("1m", [toned(config)]);
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  const draw: LineDraw = { op: "set", points: [{ t: at(17), v: 5, up: true }, { t: at(18), v: 6, up: false }, { t: at(19), v: 7 }] };
  f.reply(outputsReply(1, [{ id: "plot:선", draw }, { id: "plot:막대", draw }]));
  f.layer.flush();
  const [line, bars] = f.active;
  const tones = () => line!.data.slice(-3).map((row) => (row as { tone?: string }).tone);

  expect(tones()).toEqual([TOKENS.up, TOKENS.down, undefined]);
  expect(bars!.data.slice(0, 2).map((row) => row.color)).toEqual([withAlpha(TOKENS.up, DEFAULT_FLOW_BAR_OPACITY), withAlpha(TOKENS.down, DEFAULT_FLOW_BAR_OPACITY)]);

  f.layer.setConfigs([toned(colored({ 선: { color: "ind-1" } }))], []);
  f.layer.flush();
  expect(tones()).toEqual([TOKENS.ind["ind-1"], TOKENS.down, undefined]);
  f.layer.dispose();
});

test("whale_net은 화면 왼쪽 끝이 장중이거나 앞 봉이 가려져도 그 봉의 순매수만 낸다", async () => {
  const totals = Array.from({ length: 20 }, (_, i) => ({ t: at(i), whaleNetMillionWon: 1_000 + i, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }));
  const fetchTickCvd: MicroFamilyDeps["fetchTickCvd"] = async () => ({ symbol: "005930", period: "1m", state: "ready", points: totals });
  const column = async (bars: Bar[]) => {
    const f = fixture("1m", [customConfig([{ label: "값" }], { series: ["whale_net"] })], CUSTOM_PANELS, false, undefined, { fetchTickCvd });
    f.layer.setMicroTarget({ symbol: "005930", period: "1m" }, true);
    f.layer.reset({ bars, current: null, nextBefore: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    f.layer.flush();
    const sent = Array.from(latestCreate(f).materials!.cols.whale_net!);
    f.layer.dispose();
    return sent;
  };
  const whole = await column(CONFIRMED);
  expect(whole.slice(0, 3)).toEqual([1_000_000_000, 1_000_000, 1_000_000]);
  expect(await column(CONFIRMED.slice(10))).toEqual(whole.slice(10));
});

test("이전 선 겹침은 잡은 때의 선을 점선으로 더 그리고 범례와 새 값에 끼지 않으며, 놓으면 지운다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  const drawnBefore = f.active.length;
  const before = f.line("conversion").data.slice();
  const rows = f.layer.rows(null).map((row) => row.id);

  f.layer.setGhost(ICHIMOKU);

  const ghosts = f.active.slice(drawnBefore);
  expect(ghosts).toHaveLength(5);
  expect(f.layer.ghostLineCount()).toBe(5);
  expect(ghosts.every((series) => series.options.some((options) => (options as { lineStyle?: string }).lineStyle === "dashed"))).toBe(true);
  expect(ghosts[0]!.data).toEqual(before);
  expect(f.layer.rows(null).map((row) => row.id)).toEqual(rows);

  const changed = { ...ICHIMOKU, spec: { ...ICHIMOKU.spec, conversion: 4 } } as IndicatorConfig;
  f.layer.setConfigs([changed], []);
  f.reply(created(2, { ...CREATED, conversion: set(range(0, 19), 9) }));
  expect(f.line("conversion").data).not.toEqual(before);
  expect(f.active.at(-5)!.data).toEqual(before);

  f.layer.setGhost(null);
  expect(f.layer.ghostLineCount()).toBe(0);
  expect(f.active).toHaveLength(drawnBefore);
});

test("이전 선 겹침을 잡은 지표가 사라지면 겹침도 지운다", () => {
  const f = fixture();
  f.layer.reset({ bars: CONFIRMED, current: null, nextBefore: null });
  f.reply(created(1));
  f.layer.setGhost(ICHIMOKU);

  f.layer.setConfigs([], []);

  expect(f.layer.ghostLineCount()).toBe(0);
  expect(f.active).toEqual([]);
});

describe("다른 종목을 읽는 내 지표", () => {
  const peerRuntime: ScriptRuntime = {
    newEngine: (request, cols, _materials, _base, frames) => {
      const code = request.reads[0]!;
      const peer = new Map(frames[code] ? Array.from(frames[code].t, (t, i) => [t, frames[code]!.c[i]!]) : []);
      return {
        lines: () => request.lines.map((line) => line.id),
        shift: () => 0,
        line: () => Float64Array.from(cols.t, (t) => peer.get(t) ?? Number.NaN),
        preview: (t) => Float64Array.of(peer.get(t) ?? Number.NaN),
        pushConfirmed: (t) => Float64Array.of(peer.get(t) ?? Number.NaN),
        advanceSymbol: (_code, _confirmed, bar) => void peer.set(bar[0], bar[4]),
        free: () => {},
      };
    },
  };

  async function mounted(symbols: string[], reply: (q: BarsQuery) => ReturnType<NonNullable<MaterialFeedDeps["fetchPage"]>>) {
    let receive: (m: SubEvent) => void = () => {};
    const config = customConfig([{ label: "상대" }]);
    const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
    const reading = { ...config, spec: { ...spec, definition: { ...spec.definition!, symbols } } };
    const series: FakeSeries[] = [];
    const add = () => {
      series.push(new FakeSeries());
      return series.at(-1)!;
    };
    const chart = { addSeries: add, addCustomSeries: add, removeSeries: () => {}, panes: () => [] };
    let listener: PortListener | undefined;
    const engines = new Engines({ specErrors: () => null, newEngine: () => { throw new Error("기본 지표 없음"); }, futureBarStarts: () => new Float64Array() }, { load: () => Promise.resolve(peerRuntime), emit: (m) => listener?.message(m as Exclude<FromWorker, { type: "fatal" }>) });
    const layer = new IndicatorLayer(
      { chart: chart as unknown as IChartApi, tokens: () => TOKENS, isIndex: () => false, period: () => "1m", requestFrame: () => {}, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw(), seriesKey: (p) => ({ symbol: "005930", venue: "krx", period: p }) },
      (opened) => {
        listener ??= opened;
        return {
          chart: 1,
          post: (message) => {
            const out = engines.handle(message);
            if (out) opened.message(out as Exclude<FromWorker, { type: "fatal" }>);
          },
          close: () => {},
        };
      },
      undefined,
      {},
      undefined,
      { fetchPage: reply, socket: { subscribe: (_key, handler) => ((receive = handler), () => {}) } },
    );
    layer.setConfigs([reading], CUSTOM_PANELS);
    layer.reset({ bars: CONFIRMED.slice(0, 19), current: CONFIRMED[19]!, nextBefore: null });
    await vi.dynamicImportSettled();
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    const values = () => [...layer.rows(at(19))[0]!.values.map((value) => value.text), layer.rows(at(19))[0]!.reason];
    return { layer, values, emit: (m: SubEvent) => receive(m) };
  }

  const page = (q: BarsQuery, bars: Bar[], current: Bar) => ({ symbol: q.symbol, venue: q.venue, period: q.period, bars, current, nextBefore: null, seq: 0 });

  test("합성 시세를 받은 뒤 1초 안에 선 값이 바뀐다", async () => {
    const f = await mounted(["000660"], (q) => Promise.resolve(page(q, range(0, 18).map((m) => bar(m, 500)), bar(19, 600))));
    expect(f.values()).toEqual(["상대 600", undefined]);
    vi.useFakeTimers();
    f.emit({ type: "bar", seq: 1, bar: bar(19, 700) } as SubEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.values()).toEqual(["상대 700", undefined]);
    vi.useRealTimers();
    f.layer.dispose();
  });

  test("없는 종목은 범례에 이유를 보인다", async () => {
    const f = await mounted(["999999"], () => Promise.reject(new ApiRequestError("unknown_symbol", "없는 종목입니다")));
    expect(f.values()).toEqual(["상대 —", "없는 종목: 999999"]);
    f.layer.dispose();
  });
});
