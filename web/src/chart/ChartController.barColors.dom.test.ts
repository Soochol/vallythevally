// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import type { LibraryEntry } from "../stores/customIndicators";
import { useCustomIndicators } from "../stores/customIndicators";
import { toChartTime } from "../lib/time";

interface Datum {
  time: number;
  color?: string;
}

const main = vi.hoisted(() => ({ data: [] as Datum[], sets: 0, updates: 0 }));

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  const mock = createMockLightweightCharts(actual);
  const candles: unknown[] = [actual.CandlestickSeries, actual.BarSeries, actual.LineSeries];
  return {
    ...mock,
    createChart: (el: HTMLElement) => {
      const chart = mock.createChart(el);
      return {
        ...chart,
        addSeries: (definition: unknown) => {
          const series = chart.addSeries(definition);
          if (!candles.includes(definition)) return series;
          return {
            ...series,
            setData: (data: Datum[]) => {
              series.setData(data);
              main.data = [...data];
              main.sets += 1;
            },
            update: (datum: Datum) => {
              series.update(datum);
              const at = main.data.findIndex((held) => held.time === datum.time);
              if (at < 0) main.data.push(datum);
              else main.data[at] = datum;
              main.updates += 1;
            },
          };
        },
      };
    },
  };
});

vi.mock("../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../stores/customIndicators")>()),
  followCustomIndicators: () => Promise.resolve(),
}));

import { ChartController, type ControllerDeps } from "./ChartController";
import { createChartControllerHarness, dayBar, flush, kst, pageOf, setupChartControllerDomTest } from "./chartControllerTestHarness";
import "./indicators/customExtras";
import type { PortListener } from "./indicators/client";
import type { Point } from "./indicators/protocol";
import { type MainSeries, setMainData, updateMainBar } from "./series";
import type { ChartSettings, IndicatorConfig } from "./settings";
import { mixOpaqueHex, readThemeTokens, SERIES_DIM_MIX } from "./theme";

setupChartControllerDomTest();

const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };
const DAYS = [dayBar("2026-11-04", 70_000), dayBar("2026-11-05", 71_000), dayBar("2026-11-06", 72_000)];
const CURRENT = dayBar("2026-11-09", 73_000);
const [FIRST, SECOND] = [kst("2026-11-04T00:00:00"), kst("2026-11-05T00:00:00")];

const MINE: LibraryEntry = {
  id: "doc",
  name: "칠",
  source: "",
  look: { plots: [], place: null },
  revision: 1,
  definition: { name: "칠", source: "", params: [], plots: [], marks: [], fills: [], paints: [{ label: "급증", kind: "bar_color", at: SPAN }], numbers: [], alerts: [], series: ["close"], frames: [], symbols: [], place: "price", cloud: null, choices: [], unscreenable: null, dayOnly: null },
};

const PAINTING: IndicatorConfig = {
  id: "mine",
  spec: { kind: "custom", indicatorId: "doc", params: {}, definition: null },
  panel: "price",
  visible: true,
  style: { colors: [], width: 1 },
};

const tokens = (color: string) => ({ ...readThemeTokens(), chartBg: "#15181C", ind: { ...readThemeTokens().ind, "ind-2": color } });
const colored = () => main.data.filter((datum) => datum.color !== undefined).map((datum) => [datum.time, datum.color]);
const painted = (color: string, ...times: number[]) => times.map((t) => [toChartTime(t), color]);

async function frames() {
  await flush();
  await vi.dynamicImportSettled();
  await flush();
  await flush();
}

async function fixture() {
  let listener: PortListener | undefined;
  class Wired extends ChartController {
    constructor(el: HTMLElement, deps: ControllerDeps) {
      super(el, { ...deps, indicators: (next) => ((listener = next), deps.indicators!(next)) });
    }
  }
  const h = createChartControllerHarness(Wired);
  const indicators = [PAINTING];
  const view = (settings: Partial<ChartSettings> = {}, symbol = "005930") => h.view("D", { symbol }, { indicators, ...settings });
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  h.controller.setTheme(tokens("#22AA22"));
  h.controller.apply(view());
  h.normal.shift()!.resolve(pageOf("D", DAYS, null, CURRENT));
  await frames();
  let gen = 0;
  const answer = async () => {
    const created = h.workerMessages.findLast((message) => message.type === "create");
    if (created?.type !== "create") throw new Error("계산 요청이 없다");
    gen = created.gen;
    const points: Point[] = [{ t: FIRST, v: 0 }, { t: SECOND, v: 1 }, { t: CURRENT.t, v: 1 }];
    listener!.message({ type: "created", chart: 1, results: [{ id: "mine", gen, ok: true, lines: [{ id: "bar_color:급증", shift: 0 }], draws: [{ op: "set", points }] }] });
    await frames();
  };
  await answer();
  const tail = async (v: number) => {
    listener!.message({ type: "tail", chart: 1, results: [{ id: "mine", gen, ok: true, draws: [{ op: "update", point: { t: CURRENT.t, v } }] }] });
    await frames();
  };
  return { h, view, answer, tail };
}

test("봉 색은 조건이 맞은 봉만 바꾸고, 진행 중인 봉만 달라지면 그 봉만 고치며, 그대로면 다시 그리지 않는다", async () => {
  const f = await fixture();
  expect(colored()).toEqual(painted("#22AA22", SECOND, CURRENT.t));

  const { sets, updates } = main;
  await f.tail(1);
  expect([main.sets - sets, main.updates - updates]).toEqual([0, 0]);

  await f.tail(0);
  expect([main.sets - sets, main.updates - updates]).toEqual([0, 1]);
  expect(colored()).toEqual(painted("#22AA22", SECOND));
  f.h.controller.dispose();
});

test("봉 색은 테마와 차트 모양이 바뀌어도 맞고, 숨기거나 지우거나 종목을 바꾸면 원래 색으로 돌아온다", async () => {
  const f = await fixture();
  const apply = async (...args: Parameters<typeof f.view>) => {
    f.h.controller.apply(f.view(...args));
    await frames();
  };

  f.h.controller.setTheme(tokens("#AA22AA"));
  await frames();
  expect(colored()).toEqual(painted("#AA22AA", SECOND, CURRENT.t));

  await apply({ style: "line" });
  expect(colored()).toEqual([]);
  await apply({ style: "bar" });
  expect(colored()).toEqual(painted("#AA22AA", SECOND, CURRENT.t));

  await apply({ style: "bar", indicators: [{ ...PAINTING, visible: false }] });
  expect(colored()).toEqual([]);
  await apply({ style: "bar" });
  await f.answer();
  expect(colored()).toEqual(painted("#AA22AA", SECOND, CURRENT.t));

  await apply({ style: "bar", indicators: [] });
  expect(colored()).toEqual([]);

  await apply({ style: "bar" }, "000660");
  f.h.normal.shift()!.resolve({ ...pageOf("D", DAYS, null, CURRENT), symbol: "000660" });
  await frames();
  expect(colored()).toEqual([]);
  f.h.controller.dispose();
});

test("다시보기의 흐린 봉은 바꾼 색도 흐리게 그리고, 실시간 갱신도 같은 색을 쓴다", () => {
  const drawn: Datum[] = [];
  const series = { style: "candle", api: { setData: (data: Datum[]) => drawn.push(...data), update: (datum: Datum) => drawn.push(datum) }, painted: new Map([[FIRST, "#22AA22"], [SECOND, "#22AA22"]]) } as unknown as MainSeries;
  const theme = tokens("#22AA22");

  setMainData(series, DAYS.slice(0, 2), theme, FIRST);
  updateMainBar(series, DAYS[1]!, theme, undefined);

  expect(drawn.map((datum) => datum.color)).toEqual(["#22AA22", mixOpaqueHex("#22AA22", theme.chartBg, SERIES_DIM_MIX), "#22AA22"]);
});
