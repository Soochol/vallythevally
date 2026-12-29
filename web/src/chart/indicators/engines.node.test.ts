import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import type { IndicatorSpec } from "../../api/generated/IndicatorSpec";
import type { Period } from "../../api/generated/Period";
import init, * as wasm from "../../wasm/indicators/indicators.js";
import { type Engine, Engines, type ScriptRuntime, type Wasm } from "./engines";
import type { BarTuple, Columns, Created, EngineRequest, EngineResult, Frames, FromWorker, LineDraw, Point } from "./protocol";
import { isTechnical, KIND_ORDER, KINDS, specLines } from "./kinds";
import { scriptAdapter, wasmAdapter } from "./wasm";

let real: Wasm;

const panic = () => Object.assign(new Error("unreachable"), { name: "RuntimeError" });
let bars: BarTuple[];

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

function weekdays(from: string, n: number): number[] {
  const out: number[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); out.length < n; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(kst(d.toISOString().slice(0, 10) + "T00:00:00"));
  }
  return out;
}

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/indicators/indicators_bg.wasm", import.meta.url)) });
  real = wasmAdapter(wasm);
  const csv = await readFile(new URL("../../../../crates/indicators/tests/reference/input.csv", import.meta.url), "utf8");
  const [, ...rows] = csv.trim().split("\n").filter((l) => !l.startsWith("#"));
  const times = weekdays("2025-01-06", rows.length);
  bars = rows.map((r, i) => {
    const [open, high, low, close, volume] = r.split(",").map(Number) as [number, number, number, number, number];
    return [times[i]!, open, high, low, close, volume, close * volume];
  });
});

function columns(bs: BarTuple[]): Columns {
  const col = (k: number) => Float64Array.from(bs, (b) => b[k]!);
  return { t: col(0), o: col(1), h: col(2), l: col(3), c: col(4), v: col(5), value: col(6) };
}

const ICHIMOKU: IndicatorSpec = { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 };
const VOLUME: IndicatorSpec = { kind: "volume", maPeriod: 20 };

function create(engines: Engines, specs: IndicatorSpec[], confirmed: BarTuple[], current: BarTuple | null, period: Period = "D", gen = 1) {
  const out = engines.handle({
    type: "create", chart: 1, gen, period, cols: columns(confirmed), current,
    engines: specs.map((s, i) => ({ id: `e${i}`, spec: JSON.stringify(s) })),
  });
  if (out?.type !== "created") throw new Error("created가 아님");
  return out.results;
}

const bar = (engines: Engines, kind: "preview" | "confirm", b: BarTuple) => {
  const out = engines.handle({ type: "bar", chart: 1, kind, bar: b }) as Extract<FromWorker, { type: "tail" }>;
  return out.results;
};

/** Lightweight Charts의 `setData`·`update` 규칙을 따라 그리는 가짜 시리즈. 마지막 점보다 이른 update는 실패다. */
function applyDraw(series: Point[], d: LineDraw): Point[] {
  if (d.op === "none") return series;
  if (d.op === "set") return d.points;
  const last = series[series.length - 1];
  if (last && d.point.t < last.t) throw new Error(`마지막 점보다 이른 update: ${d.point.t} < ${last.t}`);
  return last?.t === d.point.t ? [...series.slice(0, -1), d.point] : [...series, d.point];
}

const okDraws = (r: EngineResult | Created) => {
  if (!r.ok) throw new Error(r.message);
  return r.draws;
};

test("일목균형표: 선행스팬은 마지막 봉 뒤 미래 시각에, 후행스팬은 25봉 앞 과거 시각에 놓인다", () => {
  const confirmed = bars.slice(0, 100);
  const current = bars[100]!;
  const [r] = create(new Engines(real), [ICHIMOKU], confirmed, current);
  if (!r?.ok) throw new Error("만들지 못함");
  expect(r.lines.map((l) => [l.id, l.shift])).toEqual([["conversion", 0], ["base", 0], ["spanA", 25], ["spanB", 25], ["lagging", -25]]);
  const last = (li: number) => (r.draws[li] as Extract<LineDraw, { op: "set" }>).points.at(-1)!.t;
  const future = Array.from(wasm.futureBarStarts("D", current[0], 25));
  expect(last(0)).toBe(current[0]);
  expect(last(2)).toBe(future[24]);
  expect(last(2)).toBeGreaterThan(current[0]);
  expect(last(4)).toBe(bars[100 - 25]![0]);
});

test("체결을 흘려도 모든 선의 update는 그 선의 마지막 점만 바꾸고, 결과는 처음부터 다시 만든 것과 같다", () => {
  const engines = new Engines(real);
  const start = 80;
  const results = create(engines, [ICHIMOKU, VOLUME, { kind: "macd", fast: 12, slow: 26, signal: 9 }], bars.slice(0, start), null);
  let series = results.map((r) => okDraws(r).map((d) => applyDraw([], d)));
  const feed = (rs: EngineResult[]) => {
    expect(rs).toHaveLength(3);
    series = rs.map((r, i) => okDraws(r).map((d, li) => applyDraw(series[i]![li]!, d)));
    rs.forEach((r) => okDraws(r).forEach((d) => expect(d.op).not.toBe("set")));
  };
  for (let i = start; i < start + 30; i++) {
    const b = bars[i]!;
    const ticks: BarTuple[] = [[b[0], b[1], b[1], b[1], b[1], 1, Number.NaN], [b[0], b[1], b[2], b[3], b[4] - 1, b[5] - 1, Number.NaN], b];
    for (const tick of ticks) feed(bar(engines, "preview", tick));
    feed(bar(engines, "confirm", b));
  }
  const next = bars[start + 30]!;
  feed(bar(engines, "preview", next));

  const fresh = create(new Engines(real), [ICHIMOKU, VOLUME, { kind: "macd", fast: 12, slow: 26, signal: 9 }], bars.slice(0, start + 30), next);
  expect(series).toEqual(fresh.map((r) => okDraws(r).map((d) => applyDraw([], d))));
});

test("새 봉이 예상한 미래 칸과 다르면(체결 없던 분) 선행스팬만 다시 놓는다", () => {
  const engines = new Engines(real);
  const minutes = Array.from({ length: 80 }, (_, i) => kst("2026-11-09T09:00:00") + i * 60);
  const minuteBars = bars.slice(0, 80).map((b, i) => [minutes[i]!, ...b.slice(1)] as BarTuple);
  create(engines, [ICHIMOKU], minuteBars, null, "1m");
  const skipped: BarTuple = [minutes[79]! + 120, ...bars[80]!.slice(1)] as BarTuple;
  const [r] = bar(engines, "preview", skipped);
  expect(okDraws(r!).map((d) => d.op)).toEqual(["update", "update", "set", "set", "update"]);
  const fresh = create(new Engines(real), [ICHIMOKU], minuteBars, skipped, "1m");
  expect((okDraws(r!)[2] as Extract<LineDraw, { op: "set" }>).points).toEqual((okDraws(fresh[0]!)[2] as Extract<LineDraw, { op: "set" }>).points);
});

test("거래량 막대 점은 그 봉의 등락을 싣는다", () => {
  const [r] = create(new Engines(real), [{ kind: "volume", maPeriod: null }], bars.slice(0, 3), null);
  const pts = (okDraws(r!)[0] as Extract<LineDraw, { op: "set" }>).points;
  expect(pts.map((p) => p.up)).toEqual(bars.slice(0, 3).map((b) => b[4] >= b[1]));
  expect(pts.map((p) => p.v)).toEqual(bars.slice(0, 3).map((b) => b[5]));
});

test("설정값이 틀리면 spec 오류, 이어지지 않는 봉은 그 엔진만 calc 오류로 버린다", () => {
  const engines = new Engines(real);
  const rs = create(engines, [{ kind: "ma", method: "sma", period: 0 }, { kind: "ma", method: "sma", period: 5 }], bars.slice(0, 10), null);
  expect(rs.map((r) => (r.ok ? "ok" : r.error))).toEqual(["spec", "ok"]);
  expect(bar(engines, "confirm", bars[10]!).map((r) => r.ok)).toEqual([true]);
  expect(bar(engines, "preview", bars[10]!).map((r) => (r.ok ? "ok" : r.error))).toEqual(["calc"]);
  expect(bar(engines, "preview", bars[11]!)).toEqual([]);
});

test("엔진 하나가 panic해도 같은 칸의 다른 엔진은 계속 계산한다", () => {
  let broken: Engine | null = null;
  const faulty: Wasm = {
    ...real,
    newEngine: (spec, cols) => {
      const e = real.newEngine(spec, cols);
      if (!spec.includes('"period":7')) return e;
      broken = e;
      return Object.assign(Object.create(Object.getPrototypeOf(e)), e, {
        lines: () => e.lines(), shift: (i: number) => e.shift(i), line: (i: number) => e.line(i), free: () => { throw panic(); },
        preview: () => { throw panic(); },
        pushConfirmed: () => { throw panic(); },
      }) as Engine;
    },
  };
  const engines = new Engines(faulty);
  create(engines, [{ kind: "ma", method: "sma", period: 7 }, { kind: "rsi", period: 14, signal: null }], bars.slice(0, 30), null);
  expect(broken).not.toBeNull();
  const first = bar(engines, "preview", bars[30]!);
  expect(first.map((r) => (r.ok ? "ok" : r.error))).toEqual(["calc", "ok"]);
  const after = bar(engines, "confirm", bars[30]!);
  expect(after.map((r) => [r.id, r.ok])).toEqual([["e1", true]]);
});

test("kinds.ts의 선 순서는 wasm 엔진의 선 순서와 같다", () => {
  const specs: IndicatorSpec[] = [...KIND_ORDER.map((k) => KINDS[k].defaults).filter((s) => isTechnical(s)), { kind: "volume", maPeriod: null }, { kind: "rsi", period: 14, signal: 9 }];
  for (const spec of specs) {
    const e = real.newEngine(JSON.stringify(spec), columns(bars.slice(0, 5)));
    expect(e.lines(), spec.kind).toEqual(specLines(spec));
    e.free();
  }
});

for (const period of ["Q", "Y"] as const) {
  test(`${period}의 모든 기술지표는 해당 봉으로 계산하고 일목 선행스팬은 달력 봉만큼 이동한다`, () => {
    const specs = KIND_ORDER.map((kind) => KINDS[kind].defaults).filter((s) => isTechnical(s));
    const calendarBars: BarTuple[] = bars.slice(0, 100).map(([, ...rest], i) => [Date.UTC(1900, i * (period === "Q" ? 3 : 12), 1) / 1000 - 32400, ...rest]);
    const results = create(new Engines(real), specs, calendarBars.slice(0, -1), calendarBars.at(-1)!, period);
    for (const result of results) {
      const draws = okDraws(result);
      expect(draws.length).toBeGreaterThan(0);
      for (const draw of draws) {
        const points = applyDraw([], draw);
        expect(points.length).toBeGreaterThan(0);
        expect(points.every((p) => Number.isFinite(p.v))).toBe(true);
      }
    }
    const ichimoku = results[specs.findIndex((s) => s.kind === "ichimoku")]!;
    if (!ichimoku.ok) throw new Error("일목균형표 계산 실패");
    const last = calendarBars.at(-1)![0];
    const d = new Date((last + 32400) * 1000);
    for (const [i, line] of ichimoku.lines.entries()) {
      if (line.shift <= 0) continue;
      const expected = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + line.shift * (period === "Q" ? 3 : 12), 1) / 1000 - 32400;
      expect(applyDraw([], ichimoku.draws[i]!).at(-1)!.t).toBe(expected);
    }
  });
}

function peerRuntime() {
  const made: { id: string; frames: string[]; advanced: [string, boolean, number][] }[] = [];
  const runtime: ScriptRuntime = {
    newEngine: (request, cols, _materials, _base, frames) => {
      const code = request.reads[0];
      const peer = new Map(code && frames[code] ? Array.from(frames[code].t, (t, i) => [t, frames[code]!.c[i]!]) : []);
      const log = { id: request.source, frames: Object.keys(frames), advanced: [] as [string, boolean, number][] };
      made.push(log);
      const at = (t: number) => Float64Array.of(peer.get(t) ?? Number.NaN);
      return {
        lines: () => ["plot:x"],
        shift: () => 0,
        line: () => Float64Array.from(cols.t, (t) => peer.get(t) ?? Number.NaN),
        preview: (t) => at(t),
        pushConfirmed: (t) => at(t),
        advanceSymbol: (symbol, confirmed, bar) => {
          log.advanced.push([symbol, confirmed, bar[4]]);
          peer.set(bar[0], bar[4]);
        },
        free: () => {},
      };
    },
  };
  return { runtime, made };
}

const peerBar = (i: number, close: number): BarTuple => [bars[i]![0], close, close, close, close, 1, Number.NaN];
const scripted = (id: string, reads: string[]): EngineRequest => ({ id, script: { source: id, params: {}, materials: [], reads, lines: [{ id: "plot:x", shift: 0, candle: false, column: 0, color: null }], alerts: [] } });
const peerFrames = (closes: number[]): Frames => ({ "000660": columns(closes.map((c, i) => peerBar(i, c))), "1W": columns([bars[0]!]) });

test("상대 종목 틱은 읽는 엔진의 진행 중 봉만 다시 그리고, 안 읽는 엔진에는 그 자료가 가지 않는다", async () => {
  const { runtime, made } = peerRuntime();
  const engines = new Engines(real, { load: () => Promise.resolve(runtime), emit: () => {} });
  const request = { type: "create", chart: 1, gen: 1, period: "D", cols: columns(bars.slice(0, 2)), current: bars[2]!, frames: peerFrames([10, 11, 12]) } as const;
  engines.handle({ ...request, engines: [scripted("warm", [])] });
  await Promise.resolve();
  engines.handle({ ...request, engines: [scripted("reader", ["000660"]), scripted("weekly", ["1W"])] });
  expect(made.slice(1).map((one) => one.frames)).toEqual([["000660"], ["1W"]]);

  const out = engines.handle({ type: "symbol", chart: 1, symbol: "000660", kind: "preview", bar: peerBar(2, 99) });
  expect(out).toEqual({ type: "tail", chart: 1, results: [{ id: "reader", gen: 1, ok: true, draws: [{ op: "update", point: { t: bars[2]![0], v: 99 } }] }] });
  expect(made.map((one) => one.advanced.length)).toEqual([0, 1, 0]);
});

test("진행 중 차트 봉이 없으면 상대 확정 봉은 상태만 옮기고 답하지 않는다", async () => {
  const { runtime, made } = peerRuntime();
  const engines = new Engines(real, { load: () => Promise.resolve(runtime), emit: () => {} });
  const request = { type: "create", chart: 1, gen: 1, period: "D", cols: columns(bars.slice(0, 2)), current: null, frames: peerFrames([10, 11]) } as const;
  engines.handle({ ...request, engines: [scripted("warm", [])] });
  await Promise.resolve();
  engines.handle({ ...request, engines: [scripted("reader", ["000660"])] });
  expect(engines.handle({ type: "symbol", chart: 1, symbol: "000660", kind: "confirm", bar: peerBar(2, 12) })).toBeNull();
  expect(made[1]!.advanced).toEqual([["000660", true, 12]]);
});

test("계산기를 불러오는 동안 온 상대 종목 틱도 잃지 않는다", async () => {
  const { runtime, made } = peerRuntime();
  const emitted: FromWorker[] = [];
  const engines = new Engines(real, { load: () => Promise.resolve(runtime), emit: (m) => emitted.push(m) });
  engines.handle({ type: "create", chart: 1, gen: 1, period: "D", cols: columns(bars.slice(0, 2)), current: null, frames: peerFrames([10, 11]), engines: [scripted("reader", ["000660"])] });
  engines.handle({ type: "bar", chart: 1, kind: "preview", bar: bars[2]! });
  engines.handle({ type: "symbol", chart: 1, symbol: "000660", kind: "preview", bar: peerBar(2, 20) });
  engines.handle({ type: "bar", chart: 1, kind: "preview", bar: bars[2]! });
  engines.handle({ type: "symbol", chart: 1, symbol: "000660", kind: "preview", bar: peerBar(2, 21) });
  await Promise.resolve();
  expect(made[0]!.advanced).toEqual([["000660", false, 21]]);
  const created = emitted[0] as Extract<FromWorker, { type: "created" }>;
  expect(okDraws(created.results[0]!)).toMatchObject([{ op: "set", points: [{ v: 10 }, { v: 11 }, { t: bars[2]![0], v: 21 }] }]);
});

test("스크립트가 거절한 실행은 이유를, wasm 충돌은 계산 오류를 내고 다른 지표는 그린다", async () => {
  class Run {
    constructor(source: string) {
      if (source === "refused") throw new Error("15분봉은 30분 차트보다 길어야 합니다");
      if (source === "crash") throw panic();
    }
    line = () => Float64Array.of(1, 1);
    free = () => {};
  }
  const runtime = scriptAdapter({ IndicatorRun: Run as unknown as Parameters<typeof scriptAdapter>[0]["IndicatorRun"] });
  const emitted: FromWorker[] = [];
  const engines = new Engines(real, { load: () => Promise.resolve(runtime), emit: (m) => emitted.push(m) });
  engines.handle({ type: "create", chart: 1, gen: 1, period: "D", cols: columns(bars.slice(0, 2)), current: null, engines: [scripted("refused", []), scripted("crash", []), scripted("fine", [])] });
  await Promise.resolve();
  const results = (emitted[0] as Extract<FromWorker, { type: "created" }>).results;
  expect(results.map((r) => (r.ok ? "ok" : [r.error, r.message]))).toEqual([["refused", "15분봉은 30분 차트보다 길어야 합니다"], ["calc", "unreachable"], "ok"]);
});
