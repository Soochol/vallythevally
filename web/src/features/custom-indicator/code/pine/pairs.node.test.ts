import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { customOutputs } from "../../../../chart/indicators/custom";
import init, * as script from "../../../../wasm/script/script.js";
import { EXAMPLE_BARS } from "../../dictionary/exampleBars";
import { convertPine } from "./convert";
import { PINE_PAIRS } from "./pairs";
import { PINE_CASES, type Bars, type PineCase } from "./pineReference";

const DAY_SECONDS = 86_400;
const FIRST_DAY = 1_735_689_600;

function barsOf(rows: readonly (readonly [number, number, number, number, number])[]): Bars {
  const column = (at: number) => Float64Array.from(rows, (row) => row[at]!);
  return { t: Float64Array.from(rows, (_, i) => FIRST_DAY + i * DAY_SECONDS), open: column(0), high: column(1), low: column(2), close: column(3), volume: column(4) };
}

function randomSource(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

function stretchedBars(): Bars {
  const random = randomSource(31);
  let price = 10_000;
  return barsOf(
    Array.from({ length: 200 }, (_, i) => {
      const volume = i >= 70 && i < 100 ? 0 : i < 40 ? 1_000 : 1_000 + Math.round(random() * 900);
      if (i < 40 || (i >= 120 && i < 160)) return [price, price, price, price, volume] as const;
      const open = price;
      price = Math.max(1_000, Math.round((price + (random() - 0.5) * 900) / 100) * 100);
      return [open, Math.max(open, price) + Math.round(random() * 4) * 100, Math.min(open, price) - Math.round(random() * 4) * 100, price, volume] as const;
    }),
  );
}

function wildBars(): Bars {
  const random = randomSource(5);
  let price = 100;
  return barsOf(
    Array.from({ length: 300 }, () => {
      const open = price;
      price = Math.round(10 ** (random() * 3));
      return [open, Math.max(open, price) + 1, Math.max(0, Math.min(open, price) - 1), price, 1_000] as const;
    }),
  );
}

const SETS: readonly (readonly [string, Bars])[] = [
  ["예시", EXAMPLE_BARS],
  ["평평", stretchedBars()],
];
const WILD: readonly [string, Bars] = ["널뛰기", wildBars()];

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

function run(source: string, bars: Bars): number[][] {
  const analysis = script.analyzeIndicator(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics.map((one) => one.message).join(", ")}\n${source}`);
  const { indicator } = analysis;
  const { t, open, high, low, close, volume } = bars;
  const machine = new script.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, new Float64Array(t.length).fill(Number.NaN), [], new Float64Array(), "D", [], new Uint32Array(), new Float64Array(), new Uint8Array());
  const columns = new Map(customOutputs(indicator).map((output) => [output.id, output.column]));
  const out = indicator.plots.map((plot) => Array.from(machine.line(columns.get(`plot:${plot.label}`)!)));
  machine.free();
  return out;
}

const same = (a: number, b: number): boolean => (Number.isNaN(a) || Number.isNaN(b) ? Number.isNaN(a) && Number.isNaN(b) : Math.abs(a - b) <= Math.max(1e-6 * Number(Math.abs(b) < 1e-3), 1e-9 * Math.abs(b)));

interface Gap {
  readonly set: string;
  readonly column: number;
  readonly bar: number;
  readonly ours: number;
  readonly pine: number;
}

function firstGap([set, bars]: readonly [string, Bars], source: string, one: PineCase): Gap | null {
  const ours = run(source, bars);
  const pine = one.reference(bars);
  expect(ours.length, source).toBe(pine.length);
  const gaps = pine.flatMap((column, c) => {
    expect(ours[c]!.length).toBe(column.length);
    const bar = column.findIndex((value, i) => !same(ours[c]![i]!, value));
    return bar < 0 ? [] : [{ set, column: c, bar, ours: ours[c]![bar]!, pine: column[bar]! }];
  });
  return gaps.sort((a, b) => a.bar - b.bar)[0] ?? null;
}

const converted = (pine: string) => convertPine(`//@version=5\n${pine}`, { analyze: script.analyzeIndicator }).source;
const describeGap = (gap: Gap) => `${gap.set} 열 ${gap.column} 봉 ${gap.bar}: 우리 ${gap.ours}, 파인 ${gap.pine}`;

describe("짝 맞춘 이름", () => {
  it("모든 짝에 기준 계산이 있다", () => {
    expect([...PINE_PAIRS.keys()].filter((name) => !Object.hasOwn(PINE_CASES, name))).toEqual([]);
  });

  it.each([...PINE_PAIRS.keys()])("%s", (name) => {
    const pair = PINE_PAIRS.get(name)!;
    const cases = PINE_CASES[name] ?? [];
    expect(cases.length).toBeGreaterThan(0);
    const gaps: Gap[] = [];
    for (const one of cases) {
      const source = converted(one.pine);
      expect(source, one.pine).not.toContain("←");
      const sets = pair.differs === null ? SETS : name === "ta.supertrend" ? [...SETS, WILD] : SETS;
      const found = sets.flatMap((set) => firstGap(set, source, one) ?? []);
      gaps.push(...found);
      if (pair.differs === null) expect.soft(found.map(describeGap), `${one.pine}\n${source}`).toEqual([]);
      else expect.soft(source, one.pine).toContain(pair.differs);
    }
    if (pair.differs !== null) expect.soft(gaps.length, `${name}: 다르다고 했는데 모든 봉이 같다`).toBeGreaterThan(0);
  });
});
