// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createMockLightweightCharts, setupChartControllerDomTest } from "./chartControllerTestHarness";
import { namedHits } from "../features/price-alerts/reportIndicatorHits";
import * as indicatorAlerts from "../stores/indicatorAlerts";
import { fakeWebLocks } from "../test/fakeWebLocks";
import { ChartController } from "./ChartController";
import { alertRig, barAt, defineIndicator, indicator, loadAlertWasm } from "./indicatorAlertTestRig";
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
  vi.spyOn(navigator, "locks", "get").mockReturnValue(fakeWebLocks().locks);
  localStorage.clear();
  defineIndicator("golden", "alert(close > 100, \"골든\")\n");
});

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const bar = (index: number) => barAt("1m", index, (index * 7) % 11 < 5 ? 110 : 90);
const HISTORY = 20;

async function openTab() {
  vi.resetModules();
  return (await import("../stores/indicatorAlerts")) as typeof indicatorAlerts;
}

async function openCharts(chartConfigs: readonly IndicatorConfig[][], tabs: number) {
  const announced: string[] = [];
  const charts: { rig: ReturnType<typeof alertRig>; claims: Promise<void>[]; store: typeof indicatorAlerts }[] = [];
  for (let tab = 0; tab < tabs; tab++) {
    const store = await openTab();
    for (const configs of chartConfigs) {
      const claims: Promise<void>[] = [];
      const rig = alertRig(ChartController, {
        deps: { onIndicatorAlerts: (hits) => { claims.push(store.claimIndicatorHits(namedHits(configs, () => "삼성전자", hits))); } },
      });
      controllers.push(rig.controller);
      await rig.start(Array.from({ length: HISTORY }, (_, i) => bar(i)), configs);
      charts.push({ rig, claims, store });
    }
  }
  const endBar = async (index: number) => {
    for (const { rig, claims, store } of charts) {
      await rig.end(bar(index));
      await Promise.all(claims.splice(0));
      announced.push(...store.takeUnannouncedRings().map((ring) => ring.id));
    }
  };
  return { announced, endBar, charts };
}

test("차트 4칸과 탭 3개에 같은 지표를 띄우고 봉 100개를 끝내면 맞은 봉마다 한 번만 울린다", { timeout: 60_000 }, async () => {
  const cells = ["a", "b", "c", "d"].map((id) => [indicator("golden", { id })]);
  const { announced, endBar } = await openCharts(cells, 3);
  const ended = Array.from({ length: 100 }, (_, i) => HISTORY + i);
  for (const index of ended) await endBar(index);
  const truth = ended.map(bar).filter((one) => one.c > 100).map((one) => JSON.stringify(["005930", "1m", "golden", "골든", one.t]));
  expect(truth.length).toBeGreaterThan(30);
  expect(announced).toEqual(truth);
});

test("알림 이름이 같아도 다른 지표면 둘 다 울린다", async () => {
  defineIndicator("other", "alert(close > 105, \"골든\")\n");
  const { announced, endBar } = await openCharts([[indicator("golden")], [indicator("other")]], 1);
  await endBar(22);
  expect(bar(22).c).toBeGreaterThan(105);
  expect(announced.map((id) => JSON.parse(id)[2])).toEqual(["golden", "other"]);
});

test.each([
  ["끈", { alertsOff: true as const }],
  ["숨긴", { visible: false }],
])("%s 지표는 울리지 않는다", async (_name, patch) => {
  const { announced, endBar } = await openCharts([[indicator("golden", patch)]], 1);
  await endBar(22);
  expect(announced).toEqual([]);
});

test("끈 지표를 다시 켜면 다음 봉부터 울리고, 빼면 울리지 않는다", async () => {
  const { announced, endBar, charts } = await openCharts([[indicator("golden", { alertsOff: true })]], 1);
  const [{ rig }] = charts as [(typeof charts)[number]];
  await endBar(22);
  await rig.apply([indicator("golden")]);
  await endBar(24);
  expect(announced.map((id) => JSON.parse(id)[4])).toEqual([bar(24).t]);
  await rig.apply([]);
  await endBar(33);
  expect(bar(33).c).toBeGreaterThan(100);
  expect(announced).toHaveLength(1);
});
