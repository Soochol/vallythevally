import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as wasm from "../../wasm/indicators/indicators.js";
import initScript, * as script from "../../wasm/script/script.js";
import type { IndicatorSpec } from "../../api/generated/IndicatorSpec";
import { alertOutputs, customOutputs } from "./custom";
import { materialsIn } from "./materials";
import { Engines, type ScriptRuntime, type Wasm } from "./engines";
import type { BarTuple, Columns, Created, EngineRequest, EngineResult, FromWorker, LineDraw, MaterialFeed, Point } from "./protocol";
import { scriptAdapter, wasmAdapter } from "./wasm";

let builtin: Wasm;
let runtime: ScriptRuntime;
let bars: BarTuple[];

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/indicators/indicators_bg.wasm", import.meta.url)) });
  await initScript({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
  builtin = wasmAdapter(wasm);
  runtime = scriptAdapter(script);
  bars = weekdays("2025-01-06", 140).map((t, i): BarTuple => {
    const close = 10_000 + Math.round(400 * Math.sin(i / 7) + 13 * (i % 11));
    return [t, close - 20, close + 90, close - 110, close, 1_000 + (i % 13) * 75, Number.NaN];
  });
});

function weekdays(from: string, n: number): number[] {
  const out: number[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); out.length < n; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(Date.parse(`${d.toISOString().slice(0, 10)}T00:00:00+09:00`) / 1000);
  }
  return out;
}

const columns = (list: readonly BarTuple[]): Columns => {
  const col = (k: number) => Float64Array.from(list, (b) => b[k]!);
  return { t: col(0), o: col(1), h: col(2), l: col(3), c: col(4), v: col(5), value: col(6) };
};

function custom(id: string, source: string, params: Record<string, number> = {}): EngineRequest {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics.map((d) => d.message).join(" "));
  const lines = customOutputs(analysis.indicator);
  return { id, script: { source, params, lines, alerts: alertOutputs(analysis.indicator), materials: materialsIn(analysis.indicator.series), reads: [...analysis.indicator.frames, ...analysis.indicator.symbols] } };
}

const spec = (id: string, value: IndicatorSpec): EngineRequest => ({ id, spec: JSON.stringify(value) });

function host(load: () => Promise<ScriptRuntime> = () => Promise.resolve(runtime)) {
  const emitted: FromWorker[] = [];
  const engines = new Engines(builtin, { load, emit: (m) => emitted.push(m) });
  return { engines, emitted };
}

async function ready() {
  const made = host();
  made.engines.handle({ type: "create", chart: 9, gen: 1, period: "D", cols: columns(bars.slice(0, 2)), current: null, engines: [custom("warm", "plot(close, \"값\")")] });
  await Promise.resolve();
  made.emitted.length = 0;
  return made;
}

function create(engines: Engines, requests: EngineRequest[], confirmed: readonly BarTuple[], current: BarTuple | null, materials?: MaterialFeed) {
  const out = engines.handle({ type: "create", chart: 1, gen: 1, period: "D", cols: columns(confirmed), current, engines: requests, ...(materials ? { materials } : {}) });
  if (out?.type !== "created") throw new Error("created가 아님");
  return out.results;
}

const send = (engines: Engines, kind: "preview" | "confirm", bar: BarTuple, program?: number) =>
  (engines.handle({ type: "bar", chart: 1, kind, bar, ...(program === undefined ? {} : { materials: { program_net: program } }) }) as Extract<FromWorker, { type: "tail" }>).results;

const ok = (result: EngineResult | Created | undefined) => {
  if (!result?.ok) throw new Error(result ? result.message : "결과 없음");
  return result;
};

const made = (result: EngineResult | Created | undefined): Extract<Created, { ok: true }> => ok(result) as Extract<Created, { ok: true }>;

const applied = (points: readonly Point[], draw: LineDraw): Point[] =>
  draw.op === "none" ? [...points] : draw.op === "set" ? draw.points : [...points.filter((p) => p.t !== draw.point.t), draw.point].sort((a, b) => a.t - b.t);

function expectSamePoints(actual: readonly Point[], expected: readonly Point[]) {
  expect(actual.map((p) => p.t)).toEqual(expected.map((p) => p.t));
  actual.forEach((p, i) => expect(p.v).toBeCloseTo(expected[i]!.v, 6));
}

test("같은 봉에서 내 지표의 sma와 macd 선은 기본 지표의 선과 같은 점을 그린다", async () => {
  const { engines } = await ready();
  const requests = [
    spec("ma", { kind: "ma", method: "sma", period: 20 }),
    spec("macd", { kind: "macd", fast: 12, slow: 26, signal: 9 }),
    custom("myMa", "plot(sma(close, 20), \"평균\")"),
    custom("myMacd", "plot(macd(close, 12, 26, 9), \"MACD\")\nplot(macd_signal(close, 12, 26, 9), \"시그널\")\nplot(macd_hist(close, 12, 26, 9), \"막대\")"),
  ];
  const [ma, macd, myMa, myMacd] = create(engines, requests, bars.slice(0, 100), bars[100]!).map((r) => made(r));
  let drawn = [ma!, macd!, myMa!, myMacd!].map((r) => r.draws.map((d) => applied([], d)));
  const step = (results: EngineResult[]) => {
    const byId = new Map(results.map((r) => [r.id, ok(r).draws]));
    drawn = ["ma", "macd", "myMa", "myMacd"].map((id, engine) => drawn[engine]!.map((points, line) => applied(points, byId.get(id)![line]!)));
  };
  const moved: BarTuple = [bars[100]![0], bars[100]![1], bars[100]![2] + 500, bars[100]![3], bars[100]![4] + 500, bars[100]![5], Number.NaN];
  step(send(engines, "preview", moved));
  step(send(engines, "confirm", bars[100]!));
  for (const b of bars.slice(101)) {
    step(send(engines, "preview", b));
    step(send(engines, "confirm", b));
  }
  const builtinMacd = new Map(macd!.lines.map((line, i) => [line.id, drawn[1]![i]!]));
  expect(drawn[2]![0]!.length).toBeGreaterThan(100);
  expectSamePoints(drawn[2]![0]!, drawn[0]![0]!);
  expectSamePoints(drawn[3]![0]!, builtinMacd.get("macd")!);
  expectSamePoints(drawn[3]![1]!, builtinMacd.get("signal")!);
  expectSamePoints(drawn[3]![2]!, builtinMacd.get("histogram")!);
});

test("앞으로 민 선은 마지막 봉 뒤에, 뒤로 민 선은 과거에 놓이고 새 봉을 따라간다", async () => {
  const { engines } = await ready();
  const source = "plot(close, \"앞\", shift=3)\nplot(close, \"뒤\", shift=-3)";
  const [made] = create(engines, [custom("shift", source)], bars.slice(0, 20), null);
  let [ahead, behind] = ok(made as Created).draws.map((d) => applied([], d));
  expect(ahead![0]!.t).toBe(bars[3]![0]);
  expect(ahead!.at(-1)!.t).toBeGreaterThan(bars[19]![0]);
  expect(behind!.at(-1)).toEqual({ t: bars[16]![0], v: bars[19]![4] });
  const [result] = send(engines, "confirm", bars[20]!);
  const draws = ok(result).draws;
  ahead = applied(ahead!, draws[0]!);
  behind = applied(behind!, draws[1]!);
  expect(behind!.at(-1)).toEqual({ t: bars[17]![0], v: bars[20]![4] });
  expect(ahead!.filter((p) => p.t > bars[20]![0])).toHaveLength(3);
});

test("프로그램 자료는 봉마다 받고, 진행 중 봉의 값이 바뀌면 그 점만 다시 그린다", async () => {
  const { engines } = await ready();
  const source = "plot(program_net, \"프로그램\")\nplot(sum(program_net, 2), \"이틀\")";
  const [blank] = create(engines, [custom("p", source)], bars.slice(0, 5), null);
  expect(ok(blank as Created).draws.map((d) => d.op === "set" && d.points)).toEqual([[], []]);
  const program = { cols: { program_net: Float64Array.from([1, 2, Number.NaN, 4, 5]) }, current: { program_net: 6 } };
  const [made] = create(engines, [custom("p", source)], bars.slice(0, 5), bars[5]!, program);
  const [single, two] = ok(made as Created).draws.map((d) => applied([], d));
  expect(single!.map((p) => [p.t, p.v])).toEqual([[bars[0]![0], 1], [bars[1]![0], 2], [bars[3]![0], 4], [bars[4]![0], 5], [bars[5]![0], 6]]);
  expect(two!.at(-1)).toEqual({ t: bars[5]![0], v: 11 });
  const [result] = send(engines, "preview", bars[5]!, -10);
  expect(ok(result).draws).toEqual([{ op: "update", point: { t: bars[5]![0], v: -10 } }, { op: "update", point: { t: bars[5]![0], v: -5 } }]);
});

test("고른 숫자를 계산에 쓰고 범위를 벗어나면 끝값으로 맞춘다", async () => {
  const { engines } = await ready();
  const source = "n = param(3, 2, 5, label=\"기간\")\nplot(sma(close, n), \"평균\")";
  const results = create(engines, [custom("a", source), custom("b", source, { n: 5 }), custom("c", source, { n: 99 }), spec("five", { kind: "ma", method: "sma", period: 5 })], bars.slice(0, 30), null);
  const [three, five, clamped, builtinFive] = results.map((r) => ok(r as Created).draws.map((d) => applied([], d))[0]!);
  expectSamePoints(five!, builtinFive!);
  expectSamePoints(clamped!, builtinFive!);
  expect(three!.length).toBeGreaterThan(five!.length);
});

test("내 지표 계산기를 불러오는 동안에도 기본 지표는 바로, 순서대로 답하고 그사이 봉은 내 지표에 이어 붙는다", async () => {
  let arrive!: (value: ScriptRuntime) => void;
  const { engines, emitted } = host(() => new Promise((resolve) => (arrive = resolve)));
  const first = create(engines, [spec("ma", { kind: "ma", method: "sma", period: 2 }), custom("mine", "plot(sma(close, 2), \"평균\")")], bars.slice(0, 10), null);
  expect(first.map((r) => r.id)).toEqual(["ma"]);
  expect(send(engines, "preview", bars[10]!).map((r) => r.id)).toEqual(["ma"]);
  expect(send(engines, "confirm", bars[10]!).map((r) => r.id)).toEqual(["ma"]);
  const tail = send(engines, "preview", bars[11]!);
  expect(emitted).toEqual([]);
  arrive(runtime);
  await Promise.resolve();
  expect(emitted).toHaveLength(1);
  const message = emitted[0] as Extract<FromWorker, { type: "created" }>;
  const mine = ok(message.results[0] as Created);
  const points = applied([], mine.draws[0]!);
  expect(points.at(-1)).toEqual(ok(tail[0]).draws[0]!.op === "update" && (ok(tail[0]).draws[0] as Extract<LineDraw, { op: "update" }>).point);
  expect(send(engines, "confirm", bars[11]!).map((r) => [r.id, r.ok])).toEqual([["ma", true], ["mine", true]]);
});

test("불러오기 전에 지운 내 지표는 만들지 않고, 불러오지 못하면 실패를 알린 뒤 다시 시도한다", async () => {
  let attempts = 0;
  let fail!: (error: Error) => void;
  const { engines, emitted } = host(() => {
    attempts += 1;
    return attempts === 1 ? new Promise((_, reject) => (fail = reject)) : Promise.resolve(runtime);
  });
  create(engines, [custom("gone", "plot(close, \"값\")"), custom("kept", "plot(close, \"값\")")], bars.slice(0, 5), null);
  engines.handle({ type: "drop", chart: 1, ids: ["gone"] });
  fail(new Error("받지 못함"));
  await new Promise((resolve) => setTimeout(resolve));
  expect(emitted).toEqual([{ type: "created", chart: 1, results: [{ id: "kept", gen: 1, ok: false, error: "calc", message: "받지 못함" }] }]);
  create(engines, [custom("kept", "plot(close, \"값\")")], bars.slice(0, 5), null);
  await new Promise((resolve) => setTimeout(resolve));
  expect(emitted[1]).toMatchObject({ type: "created", results: [{ id: "kept", ok: true }] });
});
const frameOf = (list: readonly BarTuple[]): Columns => {
  const weeks = new Map<number, BarTuple[]>();
  for (const one of list) {
    const day = Math.floor((one[0] + 32_400) / 86_400);
    const monday = day - ((day + 3) % 7);
    weeks.set(monday, [...(weeks.get(monday) ?? []), one]);
  }
  return columns([...weeks].map(([monday, days]): BarTuple => [monday * 86_400 - 32_400, days[0]![1], Math.max(...days.map((d) => d[2])), Math.min(...days.map((d) => d[3])), days.at(-1)![4], days.reduce((sum, d) => sum + d[5], 0), Number.NaN]));
};

const kospiAt = (i: number) => bars[i]![4] + ((i % 3) - 1) * 50;
const valueAt = (i: number) => (i % 2 === 0 ? Number.NaN : 1_000_000 + i);
const valued = (i: number) => [...bars[i]!.slice(0, 6), valueAt(i)] as BarTuple;

test("색·표시·채움 열과 긴 봉·재료·거래대금을 한 봉씩 계산한 결과가 처음부터 계산한 결과와 같다", async () => {
  const source = "plot(close, \"종가\", color=close > kospi)\nplot(value, \"거래대금\")\nmark(close > tf(\"1W\", high), \"돌파\", at=\"above\")\nfill(tf(\"1W\", high), tf(\"1W\", low), \"지난 주\")";
  const request = custom("mine", source);
  const frames = { "1W": frameOf(bars.slice(0, 121)) };
  const run = async (confirmed: number) => {
    const { engines } = await ready();
    const out = engines.handle({
      type: "create", chart: 1, gen: 1, period: "D", cols: columns(Array.from({ length: confirmed }, (_, i) => valued(i))), current: null, engines: [request], frames,
      materials: { cols: { kospi: Float64Array.from({ length: confirmed }, (_, i) => kospiAt(i)) }, current: {} },
    });
    if (out?.type !== "created") throw new Error("created가 아님");
    return { engines, drawn: made(out.results[0]).draws.map((draw) => applied([], draw)) };
  };
  const whole = await run(121);
  const stepped = await run(90);
  let drawn = stepped.drawn;
  for (let i = 90; i < 121; i++) {
    for (const kind of ["preview", "confirm"] as const) {
      const out = stepped.engines.handle({ type: "bar", chart: 1, kind, bar: valued(i), materials: { kospi: kospiAt(i) } }) as Extract<FromWorker, { type: "tail" }>;
      const { draws } = ok(out.results[0]);
      drawn = drawn.map((points, line) => applied(points, draws[line]!));
    }
  }
  expect(drawn).toEqual(whole.drawn);
  const [close, value, mark, upper, lower] = whole.drawn;
  expect(whole.drawn).toHaveLength(5);
  expect(close!.map((p) => p.up)).toEqual(Array.from({ length: 121 }, (_, i) => bars[i]![4] > kospiAt(i)));
  expect(value!.slice(0, 4).map((p) => p.v)).toEqual([0, 1, 2, 3].map((i) => (i % 2 === 0 ? ((bars[i]![2] + bars[i]![3] + bars[i]![4]) / 3) * bars[i]![5] : valueAt(i))));
  expect(mark!.some((p) => p.v === 1)).toBe(true);
  expect(upper!.length).toBeGreaterThan(0);
  expect(lower!.length).toBe(upper!.length);
});

test("다른 종목과 긴 분봉을 읽는 지표는 틱마다 이어 계산한 결과가 처음부터 계산한 결과와 같고, 나누어떨어지지 않는 분봉은 이유를 낸다", async () => {
  const open = Date.parse("2026-11-10T09:00:00+09:00") / 1000;
  const flat = (t: number, c: number): BarTuple => [t, c, c, c, c, 1, Number.NaN];
  const chartBar = (i: number) => flat(open + 60 * i, 100 + i);
  const peerBar = (i: number) => flat(open + 60 * i, 1000 + ((i * 7) % 11));
  const first = (count: number, of: (i: number) => BarTuple) => columns(Array.from({ length: count }, (_, i) => of(i)));
  const request = custom("mine", "plot(symbol(\"000660\", sma(close, 3)), \"상대\")\nplot(tf(\"15m\", close), \"15분\")");
  const fifteen = first(3, (i) => flat(open + 900 * i, 500 + i));
  const run = async (confirmed: number, period: "1m" | "10m" = "1m") => {
    const { engines } = await ready();
    const out = engines.handle({ type: "create", chart: 1, gen: 1, period, cols: first(confirmed, chartBar), current: null, engines: [request], frames: { "000660": first(confirmed, peerBar), "15m": fifteen } });
    if (out?.type !== "created") throw new Error("created가 아님");
    return { engines, result: out.results[0]! };
  };
  const whole = made((await run(40)).result).draws.map((draw) => applied([], draw));
  const stepped = await run(30);
  let drawn = made(stepped.result).draws.map((draw) => applied([], draw));
  for (let i = 30; i < 40; i++) {
    for (const kind of ["preview", "confirm"] as const) {
      for (const message of [{ type: "bar", chart: 1, kind, bar: chartBar(i) }, { type: "symbol", chart: 1, symbol: "000660", kind, bar: peerBar(i) }] as const) {
        const out = stepped.engines.handle(message) as Extract<FromWorker, { type: "tail" }> | null;
        if (out) {
          const { draws } = ok(out.results[0]);
          drawn = drawn.map((points, line) => applied(points, draws[line]!));
        }
      }
    }
  }
  expect(drawn).toEqual(whole);
  expect(whole[0]!.length).toBe(38);
  expect(whole[1]![0]).toEqual({ t: open + 900, v: 500 });
  expect((await run(30, "10m")).result).toMatchObject({ ok: false, error: "refused" });
});

test("진행 중인 봉에서 값이 비면 그 봉에 그린 선과 숫자를 지운다", async () => {
  const { engines } = await ready();
  const confirmed = bars.slice(0, 5);
  const t = confirmed.at(-1)![0] + 86_400;
  const [created] = create(engines, [custom("mine", 'number(close > open, sqrt(close - open), "폭")\nplot(sqrt(close - open), "선")')], confirmed, null);
  let drawn = made(created).draws.map((draw) => applied([], draw));
  const shown = (kind: "preview" | "confirm", close: number) => {
    const [result] = send(engines, kind, [t, 100, 120, 90, close, 10, Number.NaN]);
    const { draws } = ok(result) as Extract<EngineResult, { ok: true }>;
    drawn = drawn.map((points, line) => applied(points, draws[line]!));
    return drawn.map((points) => points.filter((point) => point.t === t).map((point) => point.v));
  };
  expect(shown("preview", 109)).toEqual([[3], [3]]);
  expect(shown("preview", 91)).toEqual([[], []]);
  expect(shown("preview", 109)).toEqual([[3], [3]]);
  expect(shown("confirm", 91)).toEqual([[], []]);
});
