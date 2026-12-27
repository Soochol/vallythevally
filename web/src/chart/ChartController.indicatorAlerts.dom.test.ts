// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { barClosesAt, barEndsAt } from "../lib/barClose";
import { alertRig, barAt, defineIndicator, indicator, loadAlertWasm, type RigOptions, scriptRuntime } from "./indicatorAlertTestRig";
import { createMockLightweightCharts, setupChartControllerDomTest } from "./chartControllerTestHarness";
import { ChartController } from "./ChartController";
import type { ScriptRuntime } from "./indicators/engines";
import type { IndicatorConfig } from "./settings";

vi.mock("lightweight-charts", async (importOriginal) => createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>()));
vi.mock("../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../stores/customIndicators")>()),
  followCustomIndicators: async () => {},
}));

setupChartControllerDomTest();

beforeAll(loadAlertWasm);

const controllers: ChartController[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  defineIndicator("golden", "alert(close > 100, \"골든\")\n");
});

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  Reflect.deleteProperty(document, "hidden");
  Reflect.deleteProperty(document, "visibilityState");
  vi.useRealTimers();
});

function rig(options?: RigOptions) {
  const made = alertRig(ChartController, options);
  controllers.push(made.controller);
  return made;
}

const LOW = 90;
const HIGH = 110;
const bar = (index: number, close: number): Bar => barAt("1m", index, close);
const bars = (count: number, close: number): Bar[] => Array.from({ length: count }, (_, i) => bar(i, close));
const golden = () => [indicator("golden")];

async function opened(configs: IndicatorConfig[] = golden(), options?: RigOptions) {
  const chart = rig(options);
  await chart.start(bars(20, LOW), configs);
  return chart;
}

async function ringsForTheNext(chart: Awaited<ReturnType<typeof opened>>, next: Bar) {
  chart.hits.length = 0;
  await chart.end(next);
  expect(chart.hitTimes()).toEqual([next.t]);
}

test("막 끝난 봉에서 참이면 한 번 울리고, 같은 확정을 다시 받아도 더 울리지 않는다", async () => {
  const chart = await opened();
  await chart.live(bar(20, HIGH));
  expect(chart.hits).toEqual([]);
  await chart.end(bar(20, HIGH));
  await chart.confirm(bar(20, HIGH));
  expect(chart.hits).toEqual([{ symbol: "005930", venue: chart.view("1m").venue, period: "1m", t: bar(20, HIGH).t, indicatorId: "golden", label: "골든" }]);
});

test("진행 중에 참이었어도 끝날 때 거짓이면 울리지 않는다", async () => {
  const chart = await opened();
  await chart.live(bar(20, HIGH));
  await chart.end(bar(20, LOW));
  expect(chart.hits).toEqual([]);
});

describe("지난 봉의 조건으로는 울리지 않는다", () => {
  test("봉이 끝나고 닫히기 전에 연 차트", async () => {
    const chart = rig();
    chart.server.bars = bars(20, HIGH);
    vi.setSystemTime(barEndsAt(bar(19, HIGH).t, "1m") * 1000 + 500);
    await chart.apply(golden());
    await chart.end(bar(19, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(20, HIGH));
  });

  test.each([
    ["넣은", [], golden()],
    ["알림을 켠", [indicator("golden", { alertsOff: true })], golden()],
    ["다시 보이게 한", [indicator("golden", { visible: false })], golden()],
  ] as const)("봉이 끝난 것을 알기 전에 %s 지표는 그 봉으로 울리지 않는다", async (_name, before, after) => {
    const chart = await opened([...before]);
    await chart.live(bar(20, HIGH));
    vi.setSystemTime(barEndsAt(bar(20, HIGH).t, "1m") * 1000 + 5_000);
    await chart.apply([...after]);
    chart.server.bars = [...chart.server.bars, bar(20, HIGH)];
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(21, HIGH));
  });

  test("봉이 끝난 것을 알기 전에 고친 지표는 그 봉으로 울리지 않는다", async () => {
    const chart = await opened();
    await chart.live(bar(20, HIGH));
    vi.setSystemTime(barEndsAt(bar(20, HIGH).t, "1m") * 1000 + 5_000);
    defineIndicator("golden", "alert(close > 101, \"골든\")\n");
    await chart.settle();
    chart.server.bars = [...chart.server.bars, bar(20, HIGH)];
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(21, HIGH));
  });

  test("차트를 열 때", async () => {
    const chart = rig();
    await chart.start(bars(20, HIGH), golden());
    await chart.confirm(bar(19, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(20, HIGH));
  });

  test("새로고침", async () => {
    const chart = await opened();
    vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)) + 500);
    chart.server.bars = [...chart.server.bars, bar(20, HIGH)];
    chart.controller.reload();
    await chart.settle();
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(21, HIGH));
  });

  test.each([
    ["종목 바꾸기", { symbol: "000660" }, "1m"],
    ["주기 바꾸기", { period: "3m" }, "3m"],
  ] as const)("%s", async (_name, overrides, period) => {
    const chart = await opened();
    const past = Array.from({ length: 20 }, (_, i) => barAt(period, i, HIGH));
    chart.server.bars = past;
    vi.setSystemTime(barClosesAt(past.at(-1)!.t, period) * 1000 + 500);
    await chart.apply(golden(), overrides);
    await chart.confirm(past.at(-1)!);
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, barAt(period, 60, HIGH));
  });

  test("끝난 뒤에 지표를 더했을 때", async () => {
    const chart = await opened([]);
    await chart.end(bar(20, HIGH));
    await chart.apply(golden());
    await chart.confirm(bar(20, HIGH));
    await chart.end(bar(21, HIGH), { incomplete: true });
    await chart.apply([...golden(), indicator("late")]);
    defineIndicator("late", "alert(close > 100, \"늦게\")\n");
    await chart.settle();
    await chart.confirm(bar(21, HIGH));
    expect(chart.hits.map((hit) => [hit.indicatorId, hit.t])).toEqual([["golden", bar(21, HIGH).t]]);
  });

  test("끝난 뒤에 param 값을 바꿨을 때", async () => {
    defineIndicator("golden", "limit = param(100, 0, 200)\nalert(close > limit, \"골든\")\n");
    const chart = await opened();
    await chart.end(bar(20, HIGH), { incomplete: true });
    await chart.apply([indicator("golden", {}, { limit: 50 })]);
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(21, HIGH));
  });

  test("끝난 뒤에 코드를 고쳤을 때", async () => {
    const chart = await opened();
    await chart.end(bar(20, HIGH), { incomplete: true });
    defineIndicator("golden", "alert(close > 50, \"골든\")\n");
    await chart.settle();
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(21, HIGH));
  });

  test("끊겼다가 다시 이어졌을 때", async () => {
    const chart = await opened();
    await chart.end(bar(20, LOW), { incomplete: true });
    chart.server.bars = [...bars(20, LOW), bar(20, HIGH), bar(21, HIGH), bar(22, HIGH)];
    vi.setSystemTime(chart.closesAtMs(bar(22, HIGH)) + 500);
    await chart.resync();
    for (const missed of chart.server.bars.slice(20)) await chart.confirm(missed);
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(23, HIGH));
  });

  test("PC가 잠들었다 깨어났을 때", async () => {
    const chart = await opened();
    vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)) + 600_000);
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
    await ringsForTheNext(chart, bar(32, HIGH));
  });
});

test.each([
  [44_000, 1],
  [46_000, 0],
])("끝난 것을 %i ms 뒤에 알면 %i번 울린다", async (late, count) => {
  const chart = await opened();
  vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)) + late);
  await chart.confirm(bar(20, HIGH));
  expect(chart.hits).toHaveLength(count);
});

test.each([
  [89_000, 1],
  [91_000, 0],
])("값이 %i ms 뒤에 오면 %i번 울린다", async (late, count) => {
  const chart = await opened();
  await chart.end(bar(20, HIGH), { incomplete: true });
  vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)) + late);
  await chart.confirm(bar(20, HIGH));
  expect(chart.hits).toHaveLength(count);
});

describe("불완전한 봉은 조회한 값으로 판단한다", () => {
  test.each([
    [LOW, HIGH, 1],
    [HIGH, LOW, 0],
  ])("서버가 다시 받으라고 할 때: 만든 값 %i, 조회한 값 %i이면 %i번", async (made, fetched, count) => {
    const chart = await opened();
    await chart.end(bar(20, made), { incomplete: true });
    expect(chart.hits).toEqual([]);
    await chart.replaced([...bars(20, LOW), bar(20, fetched)]);
    expect(chart.hits).toHaveLength(count);
  });

  test.each([
    [LOW, HIGH, 1],
    [HIGH, LOW, 0],
  ])("확정 없이 다음 봉이 열릴 때: 만든 값 %i, 조회한 값 %i이면 %i번", async (made, fetched, count) => {
    const chart = await opened();
    await chart.live(bar(20, made));
    chart.server.bars = [...bars(20, LOW), bar(20, fetched)];
    vi.setSystemTime(chart.closesAtMs(bar(20, made)) + 1_000);
    await chart.live(bar(21, HIGH));
    expect(chart.hitTimes()).toEqual(count === 1 ? [bar(20, fetched).t] : []);
  });
});

const CHANGES = [
  ["숨김", [indicator("golden", { visible: false })]],
  ["제거", []],
  ["알림 끔", [indicator("golden", { alertsOff: true })]],
] as const;

describe.each(CHANGES)("%s", (_name, changed) => {
  test("처음부터면 울리지 않는다", async () => {
    const chart = await opened([...changed]);
    await chart.end(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
  });

  test("끝난 것을 안 뒤 값이 오기 전이면 울리지 않고, 되돌려도 그 봉은 울리지 않는다", async () => {
    const chart = await opened();
    await chart.end(bar(20, HIGH), { incomplete: true });
    await chart.apply([...changed]);
    await chart.apply(golden());
    await chart.confirm(bar(20, HIGH));
    expect(chart.hits).toEqual([]);
  });

  test("판단을 맡긴 뒤 답이 오기 전이면 울리지 않는다", async () => {
    const chart = await opened();
    vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)));
    chart.emit({ type: "confirmed", sub: "s", seq: 1, bar: bar(20, HIGH) });
    expect(chart.posted.at(-1)?.type).toBe("judge");
    await chart.apply([...changed]);
    expect(chart.hits).toEqual([]);
  });
});

test("판단을 맡긴 뒤 종목을 바꾸면 답을 버린다", async () => {
  const chart = await opened();
  vi.setSystemTime(chart.closesAtMs(bar(20, HIGH)));
  chart.emit({ type: "confirmed", sub: "s", seq: 1, bar: bar(20, HIGH) });
  await chart.apply(golden(), { symbol: "000660" });
  expect(chart.hits).toEqual([]);
});

test("한 지표의 계산이 실패해도 다른 지표는 울린다", async () => {
  const real = scriptRuntime();
  const runtime: ScriptRuntime = {
    newEngine: (...args) => {
      const engine = real.newEngine(...args);
      if (!args[0].source.includes("터짐")) return engine;
      return { ...engine, line: () => { throw new Error("주입한 실패"); } };
    },
  };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  defineIndicator("broken", "alert(close > 100, \"터짐\")\n");
  const chart = await opened([indicator("broken"), indicator("golden")], { scripts: () => Promise.resolve(runtime) });
  await chart.end(bar(20, HIGH));
  expect(chart.hits.map((hit) => hit.label)).toEqual(["골든"]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("주입한 실패"));
});

test("코드 엔진이 아직 뜨기 전에 끝난 봉은 엔진이 만들어진 뒤 그 봉의 값으로 판단한다", async () => {
  let load!: (runtime: ScriptRuntime) => void;
  const chart = await opened(golden(), { scripts: () => new Promise((resolve) => { load = resolve; }) });
  await chart.end(bar(20, HIGH));
  await chart.live(bar(21, LOW));
  expect(chart.hits).toEqual([]);
  load(scriptRuntime());
  await chart.settle();
  expect(chart.hitTimes()).toEqual([bar(20, HIGH).t]);
});

test.each([
  ["정규장만 보면 장 밖 봉은 울리지 않는다", true, 400, 0],
  ["정규장만 봐도 장 안 봉은 울린다", true, 20, 1],
  ["모든 시간을 보면 장 밖 봉도 울린다", false, 400, 1],
])("%s", async (_name, regularHoursOnly, index, count) => {
  const chart = rig();
  await chart.start(bars(20, LOW), golden(), {}, { regularHoursOnly });
  await chart.end(bar(index, HIGH));
  expect(chart.hits).toHaveLength(count);
});

test("과거 날짜를 보는 동안에는 울리지 않는다", async () => {
  const days = Array.from({ length: 30 }, (_, i) => barAt("D", i, LOW));
  const chart = rig();
  await chart.start(days, golden(), { period: "D" });
  expect(await chart.controller.jumpToDate("2020-01-17")).toBe("moved");
  await chart.settle();
  await chart.end(barAt("D", 30, HIGH));
  expect(chart.hits).toEqual([]);
});

describe("뒤로 간 화면", () => {
  const hide = () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  test("문서가 숨겨지고 차트가 가려져도 판단한다", async () => {
    const chart = await opened();
    hide();
    chart.controller.setActive(false);
    await chart.end(bar(20, HIGH));
    expect(chart.hitTimes()).toEqual([bar(20, HIGH).t]);
  });

  test("켜 둔 알림이 읽는 자료의 구독만 남긴다", async () => {
    defineIndicator("tape", "alert(trade_speed > 0, \"빠름\")\n");
    defineIndicator("program", "plot(program_net, \"프로그램\")\n");
    const chart = await opened([indicator("tape"), indicator("program")]);
    const kinds = () => chart.feeds.map((feed) => feed.kind).sort();
    expect(kinds()).toEqual(["program", "trades"]);
    chart.controller.setActive(false);
    expect(kinds()).toEqual(["trades"]);
    await chart.apply([indicator("tape", { alertsOff: true }), indicator("program")]);
    expect(kinds()).toEqual([]);
    await chart.apply([indicator("tape"), indicator("program")]);
    expect(kinds()).toEqual(["trades"]);
    chart.controller.setActive(true);
    expect(kinds()).toEqual(["program", "trades"]);
  });

  test.each([
    ["alert(ask_total > 0, \"잔량\")\n", true],
    ["plot(ask_total, \"잔량\")\n", false],
  ])("%s 는 숨겨진 문서에서 잔량 꼬리를 받는다: %s", async (source, keeps) => {
    defineIndicator("quote", source);
    let tails = 0;
    const chart = await opened([indicator("quote")], {
      deps: {
        fetchQuoteTotals: async (_key, range) => {
          if (range.after !== undefined) tails++;
          return { available: true, venue: "krx", days: [], points: [] };
        },
      },
    });
    hide();
    chart.controller.setActive(false);
    tails = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tails > 0).toBe(keeps);
  });
});
