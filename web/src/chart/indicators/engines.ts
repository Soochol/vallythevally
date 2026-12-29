import type { Period } from "../../api/generated/Period";
import { isTradeBarLine } from "./kinds";
import type { MaterialColumns } from "./materials";
import type { AlertColumn, AlertedIndicator, BarTuple, Columns, Created, EngineBar, EngineErrorKind, EngineRequest, EngineResult, Failed, Frames, FromWorker, LineDraw, LineInfo, Point, ScriptRequest, ToWorker } from "./protocol";

export interface Engine {
  lines(): string[];
  shift(index: number): number;
  line(index: number): Float64Array;
  preview(...bar: EngineBar): Float64Array;
  pushConfirmed(...bar: EngineBar): Float64Array;
  advanceSymbol?(code: string, confirmed: boolean, bar: BarTuple): void;
  free(): void;
}

export interface Wasm {
  specErrors(specJson: string): string[] | null;
  newEngine(specJson: string, cols: Columns): Engine;
  futureBarStarts(period: Period, lastStart: number, n: number): Float64Array;
}

export interface ScriptRuntime {
  newEngine(request: ScriptRequest, cols: Columns, materials: MaterialColumns, base: Period, frames: Frames): Engine;
}

export interface ScriptHost {
  load(): Promise<ScriptRuntime>;
  emit(message: FromWorker): void;
}

type Create = Extract<ToWorker, { type: "create" }>;
type Judge = Extract<ToWorker, { type: "judge" }>;

interface Waiting {
  msg: Create;
  request: Extract<EngineRequest, { script: ScriptRequest }>;
  missed: Tick[];
}

type Tick = { kind: "preview" | "confirm" } & ({ symbol: null; bar: EngineBar } | { symbol: string; bar: BarTuple });

interface Chart {
  period: Period;
  held: Map<string, Held>;
  waiting: Map<string, Waiting>;
  judges: Judge[];
}

interface Held {
  gen: number;
  engine: Engine;
  lines: LineInfo[];
  ahead: number;
  candle: boolean[];
  column: number[];
  color: (number | null)[];
  alerts: AlertColumn[];
  times: number[];
  up: boolean[];
  future: number[];
  current: { bar: EngineBar; values: number[] } | null;
  reads: ReadonlySet<string>;
}

export class EngineFailure extends Error {
  constructor(
    readonly kind: EngineErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Engines {
  private readonly charts = new Map<number, Chart>();
  private script: ScriptRuntime | null = null;
  private loading = false;

  constructor(private readonly wasm: Wasm, private readonly scriptHost?: ScriptHost) {}

  handle(msg: ToWorker): FromWorker | null {
    switch (msg.type) {
      case "create":
        return { type: "created", chart: msg.chart, results: this.create(msg) };
      case "bar":
        return { type: "tail", chart: msg.chart, results: this.tick(msg.chart, { symbol: null, kind: msg.kind, bar: [...msg.bar, msg.materials ?? {}] }) };
      case "symbol": {
        const results = this.tick(msg.chart, { symbol: msg.symbol, kind: msg.kind, bar: msg.bar });
        return results.length > 0 ? { type: "tail", chart: msg.chart, results } : null;
      }
      case "drop":
        this.drop(msg.chart, msg.ids);
        return null;
      case "judge":
        return this.judge(msg);
    }
  }

  private create(msg: Create): (Created | Failed)[] {
    const chart: Chart = this.charts.get(msg.chart) ?? { period: msg.period, held: new Map(), waiting: new Map(), judges: [] };
    chart.period = msg.period;
    this.charts.set(msg.chart, chart);
    const results: (Created | Failed)[] = [];
    for (const request of msg.engines) {
      this.free(chart.held, request.id);
      chart.waiting.delete(request.id);
      if ("script" in request && !this.script) chart.waiting.set(request.id, { msg, request, missed: [] });
      else results.push(this.created(chart, msg, request, []));
    }
    if (chart.waiting.size > 0) this.loadScript();
    return results;
  }

  private created(chart: Chart, msg: Create, request: EngineRequest, missed: readonly Tick[]): Created | Failed {
    const { id } = request;
    try {
      const held = this.build(msg, request);
      chart.held.set(id, held);
      for (const tick of missed) this.apply(chart.period, held, tick);
      return { id, gen: msg.gen, ok: true, lines: held.lines, draws: held.lines.map((_, li): LineDraw => ({ op: "set", points: this.allPoints(held, li) })) };
    } catch (e) {
      this.free(chart.held, id);
      const kind = e instanceof EngineFailure ? e.kind : "calc";
      return { id, gen: msg.gen, ok: false, error: kind, message: messageOf(e) };
    }
  }

  private loadScript(): void {
    const host = this.scriptHost;
    if (this.loading || !host) return;
    this.loading = true;
    host.load().then(
      (script) => {
        this.script = script;
        this.loading = false;
        this.drain((chart, { msg, request, missed }) => this.created(chart, msg, request, missed));
      },
      (e: unknown) => {
        this.loading = false;
        this.drain((_, { msg, request }) => ({ id: request.id, gen: msg.gen, ok: false, error: "calc", message: messageOf(e) }));
      },
    );
  }

  private drain(settle: (chart: Chart, waiting: Waiting) => Created | Failed): void {
    for (const [chartId, chart] of this.charts) {
      if (chart.waiting.size === 0 && chart.judges.length === 0) continue;
      const waiting = [...chart.waiting.values()];
      chart.waiting.clear();
      this.scriptHost?.emit({ type: "created", chart: chartId, results: waiting.map((one) => settle(chart, one)) });
      for (const judge of chart.judges.splice(0)) this.scriptHost?.emit(this.judged(chart, judge));
    }
  }

  private judge(msg: Judge): FromWorker | null {
    const chart = this.charts.get(msg.chart);
    if (chart && msg.ids.some((id) => chart.waiting.has(id))) {
      chart.judges.push(msg);
      return null;
    }
    return this.judged(chart, msg);
  }

  private judged(chart: Chart | undefined, { chart: chartId, ask, t, ids }: Judge): FromWorker {
    const hits = ids.flatMap((id): AlertedIndicator[] => {
      const held = chart?.held.get(id);
      const labels = held ? alertedAt(held, t) : [];
      return labels.length > 0 ? [{ id, labels }] : [];
    });
    return { type: "judged", chart: chartId, ask, t, hits };
  }

  private build(msg: Create, request: EngineRequest): Held {
    let engine: Engine;
    let reads: ReadonlySet<string> = new Set();
    if ("script" in request) {
      const frames = Object.fromEntries(request.script.reads.flatMap((code) => (msg.frames?.[code] ? [[code, msg.frames[code]]] : [])));
      reads = new Set(Object.keys(frames));
      engine = this.script!.newEngine(request.script, msg.cols, msg.materials?.cols ?? {}, msg.period, frames);
    } else {
      const errors = this.wasm.specErrors(request.spec);
      if (errors) throw new EngineFailure("spec", errors.join(" "));
      engine = this.wasm.newEngine(request.spec, msg.cols);
    }
    try {
      const lines = engine.lines().map((id, i) => ({ id, shift: engine.shift(i) }) as LineInfo);
      const ahead = Math.max(0, ...lines.map((l) => l.shift));
      const times = Array.from(msg.cols.t);
      const up = Array.from(msg.cols.c, (c, i) => c >= msg.cols.o[i]!);
      let current: Held["current"] = null;
      if (msg.current) {
        const bar: EngineBar = [...msg.current, msg.materials?.current ?? {}];
        current = { bar, values: Array.from(engine.preview(...bar)) };
        times.push(msg.current[0]);
        up.push(msg.current[4] >= msg.current[1]);
      }
      const last = times[times.length - 1];
      const future = ahead > 0 && last !== undefined ? Array.from(this.wasm.futureBarStarts(msg.period, last, ahead)) : [];
      const outputs = "script" in request ? request.script.lines : null;
      const candle = outputs ? outputs.map((l) => l.candle) : lines.map((l) => isTradeBarLine(l.id));
      const column = lines.map((_, i) => outputs?.[i]!.column ?? i);
      const color = lines.map((_, i) => outputs?.[i]!.color ?? null);
      const alerts = "script" in request ? request.script.alerts : [];
      return { gen: msg.gen, engine, lines, ahead, candle, column, color, alerts, times, up, future, current, reads };
    } catch (e) {
      safeFree(engine);
      throw e;
    }
  }

  private tick(chartId: number, tick: Tick): EngineResult[] {
    const chart = this.charts.get(chartId);
    if (!chart) return [];
    for (const { missed } of chart.waiting.values()) remember(missed, tick);
    return [...chart.held].flatMap(([id, held]): EngineResult[] => {
      try {
        const draws = this.apply(chart.period, held, tick);
        return draws ? [{ id, gen: held.gen, ok: true, draws }] : [];
      } catch (e) {
        this.free(chart.held, id);
        return [{ id, gen: held.gen, ok: false, error: e instanceof EngineFailure ? e.kind : "calc", message: messageOf(e) }];
      }
    });
  }

  private apply(period: Period, held: Held, tick: Tick): LineDraw[] | null {
    if (tick.symbol === null) return this.step(period, held, tick.kind, tick.bar);
    if (!held.reads.has(tick.symbol)) return null;
    held.engine.advanceSymbol?.(tick.symbol, tick.kind === "confirm", tick.bar);
    if (!held.current) return null;
    const before = held.current.values;
    held.current.values = Array.from(held.engine.preview(...held.current.bar));
    return this.tailDraws(held, held.current.values, before);
  }

  private step(period: Period, held: Held, kind: "preview" | "confirm", bar: EngineBar): LineDraw[] {
    const t = bar[0];
    const last = held.times[held.times.length - 1];
    const sameBar = held.current?.bar[0] === t;
    if (!sameBar && (held.current !== null || (last !== undefined && t <= last))) {
      throw new Error(`이어지지 않는 봉입니다: ${t}`);
    }
    const values = Array.from(kind === "preview" ? held.engine.preview(...bar) : held.engine.pushConfirmed(...bar));
    const before = held.current?.values ?? null;
    held.current = kind === "preview" ? { bar, values } : null;
    let regrid = false;
    if (!sameBar) {
      held.times.push(t);
      if (held.ahead > 0) {
        regrid = held.future[0] !== t;
        held.future = Array.from(this.wasm.futureBarStarts(period, t, held.ahead));
      }
    }
    held.up[held.times.length - 1] = bar[4] >= bar[1];
    return this.tailDraws(held, values, before, regrid);
  }

  private tailDraws(held: Held, values: number[], before: number[] | null, regrid = false): LineDraw[] {
    const index = held.times.length - 1;
    return held.lines.map((line, li): LineDraw => {
      if (regrid && line.shift > 0) return { op: "set", points: this.allPoints(held, li) };
      const color = held.color[li]!;
      const column = held.column[li]!;
      const point = this.pointAt(held, li, index, values[column]!, color === null ? undefined : values[color]!);
      if (point) return { op: "update", point };
      return before && this.pointAt(held, li, index, before[column]!) ? { op: "set", points: this.allPoints(held, li) } : { op: "none" };
    });
  }

  private allPoints(held: Held, li: number): Point[] {
    const whole = (column: number) => {
      const values = Array.from(held.engine.line(column));
      if (held.current) values.push(held.current.values[column]!);
      return values;
    };
    const color = held.color[li]!;
    const colors = color === null ? null : whole(color);
    const points: Point[] = [];
    whole(held.column[li]!).forEach((v, i) => {
      const p = this.pointAt(held, li, i, v, colors?.[i]);
      if (p) points.push(p);
    });
    return points;
  }

  private pointAt(held: Held, li: number, index: number, v: number, color?: number): Point | null {
    const k = index + held.lines[li]!.shift;
    const t = k < 0 ? undefined : k < held.times.length ? held.times[k] : held.future[k - held.times.length];
    if (t === undefined || Number.isNaN(v)) return null;
    if (color !== undefined) return Number.isNaN(color) ? { t, v } : { t, v, up: color !== 0 };
    return held.candle[li] ? { t, v, up: held.up[index]! } : { t, v };
  }

  private drop(chartId: number, ids: string[] | "all"): void {
    const chart = this.charts.get(chartId);
    if (!chart) return;
    for (const id of ids === "all" ? [...chart.held.keys(), ...chart.waiting.keys()] : ids) {
      this.free(chart.held, id);
      chart.waiting.delete(id);
    }
    if (chart.held.size === 0 && chart.waiting.size === 0) this.charts.delete(chartId);
  }

  private free(held: Map<string, Held>, id: string): void {
    const h = held.get(id);
    if (!h) return;
    held.delete(id);
    safeFree(h.engine);
  }
}

function alertedAt(held: Held, t: number): string[] {
  const index = held.times.lastIndexOf(t);
  if (index < 0) return [];
  const forming = held.current?.bar[0] === t ? held.current.values : null;
  try {
    return held.alerts.filter(({ column }) => (forming ? forming[column] : held.engine.line(column)[index]) === 1).map(({ label }) => label);
  } catch (e) {
    console.error(`지표 알림 판단 오류: ${messageOf(e)}`);
    return [];
  }
}

function remember(missed: Tick[], tick: Tick): void {
  for (let i = missed.length - 1; i >= 0 && missed[i]!.kind === "preview"; i--) {
    if (missed[i]!.symbol !== tick.symbol) continue;
    if (missed[i]!.bar[0] === tick.bar[0]) missed.splice(i, 1);
    break;
  }
  missed.push(tick);
}

/** panic 뒤의 엔진은 free도 던질 수 있다. 그 엔진은 이미 버렸으므로 무시한다. */
function safeFree(engine: Engine): void {
  try {
    engine.free();
  } catch {}
}
