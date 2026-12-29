// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { createMockLightweightCharts, setupChartControllerDomTest } from "./chartControllerTestHarness";
import { ChartController } from "./ChartController";
import { alertRig, barAt, defineIndicator, indicator, loadAlertWasm, scriptRuntime } from "./indicatorAlertTestRig";
import { columnsOf } from "./indicators/replayFuture";

vi.mock("lightweight-charts", async (importOriginal) => createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>()));
vi.mock("../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../stores/customIndicators")>()),
  followCustomIndicators: async () => {},
}));

setupChartControllerDomTest();

beforeAll(loadAlertWasm);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
});

afterEach(() => {
  vi.useRealTimers();
});

const SOURCE = "alert(cross_up(sma(close, 3), sma(close, 8)), \"골든\")\n";
const INITIAL = 40;
const ENDED = 1_000;
const close = (i: number) => 10_000 + Math.round(300 * Math.sin(i / 3.1) + 170 * Math.sin(i / 1.7)) + ((i * 37) % 101);

const oneShot = (bars: readonly Bar[], period: Period): number[] => {
  const engine = scriptRuntime().newEngine({ source: SOURCE, params: {}, materials: [], reads: [], lines: [], alerts: [] }, columnsOf(bars, false), {}, period, {});
  const column = engine.line(0);
  engine.free();
  return bars.filter((_, i) => column[i] === 1).map((bar) => bar.t);
};

test.each(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m", "D"] as const)(
  "%s 봉 1,000개를 끝내며 울린 목록은 한 번에 계산해 참인 봉의 목록과 같다",
  async (period) => {
    defineIndicator("golden", SOURCE);
    const final = Array.from({ length: INITIAL + ENDED + 1 }, (_, i) => barAt(period, i, close(i)));
    const chart = alertRig(ChartController);
    await chart.start(final.slice(0, INITIAL), [indicator("golden")], { period });

    for (let i = INITIAL; i < INITIAL + ENDED; i++) {
      const bar = final[i]!;
      const moved = { ...bar, h: bar.h + 400, c: bar.c + (i % 2 === 0 ? 350 : -350), l: bar.l - 400 };
      switch (i % 5) {
        case 0:
          await chart.live(moved);
          await chart.end(bar);
          break;
        case 1:
          await chart.end(bar, { incomplete: true });
          await chart.confirm(bar);
          break;
        case 2:
          await chart.end(moved, { incomplete: true });
          await chart.replaced(final.slice(0, i + 1));
          break;
        case 3:
          await chart.live(i % 2 === 0 ? bar : moved);
          chart.server.bars = final.slice(0, i + 1);
          vi.setSystemTime(chart.closesAtMs(bar) + 1_000);
          await chart.live(final[i + 1]!);
          break;
        default:
          await chart.end(bar);
      }
    }

    const ended = new Set(final.slice(INITIAL, INITIAL + ENDED).map((bar) => bar.t));
    const expected = oneShot(final.slice(0, INITIAL + ENDED), period).filter((t) => ended.has(t));
    console.info(`${period}: ${ended.size}개 중 참 ${expected.length}개, 울림 ${chart.hits.length}개`);
    expect(expected.length).toBeGreaterThan(50);
    expect(chart.hitTimes()).toEqual(expected);
    chart.controller.dispose();
  },
  120_000,
);
