// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { createConnectedFeedHarness } from "../feed/feedTestHarness";
import { indexBarRoute, type LiveIndexSource } from "../session/indexBars";
import { type PollDeps, restBarRoute } from "../session/restFeeds";
import { alertRig, barAt, defineIndicator, indicator, loadAlertWasm } from "./indicatorAlertTestRig";
import { createMockLightweightCharts, setupChartControllerDomTest } from "./chartControllerTestHarness";
import { ChartController } from "./ChartController";
import type { IndicatorConfig } from "./settings";

vi.mock("lightweight-charts", async (importOriginal) => createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>()));
vi.mock("../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../stores/customIndicators")>()),
  followCustomIndicators: async () => {},
}));

setupChartControllerDomTest();

beforeAll(async () => {
  await Promise.all([loadAlertWasm(), import("./indicators/materialFeeds")]);
});

const controllers: ChartController[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  defineIndicator("golden", "alert(close > 100, \"골든\")\n");
  defineIndicator("market", "alert(kospi > 100, \"지수\")\n");
  defineIndicator("peer", "alert(symbol(\"000660\", close) > 100, \"상대\")\n");
  defineIndicator("plain", "plot(close)\n");
});

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
});

const LOW = 90;
const HIGH = 110;
const STOCK = "005930";
const KOSPI = "IDX:001";
const PEER = "000660";
const bar = (index: number, close: number): Bar => barAt("1m", index, close);
const bars = (count: number, close: number): Bar[] => Array.from({ length: count }, (_, i) => bar(i, close));

function screen(live?: LiveIndexSource) {
  const chart = alertRig(ChartController);
  controllers.push(chart.controller);
  let hidden = false;
  const current = new Map<string, Bar>();
  const closed = new Map<string, Bar[]>();
  const asked: string[] = [];
  const deps: PollDeps = {
    set: (run, delayMs) => setTimeout(run, delayMs),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    hidden: () => hidden,
    nowMs: () => Date.now(),
    random: () => 0.5,
    getJson: async <T,>(path: string) => {
      const symbol = new URLSearchParams(path.split("?")[1]).get("symbol")!;
      asked.push(symbol);
      return { symbol, venue: null, period: "1m", bars: (closed.get(symbol) ?? []).slice(-2), current: current.get(symbol) ?? null, nextBefore: null, seq: null } satisfies BarsPage as T;
    },
  };
  const silent: LiveIndexSource = { subscribe: () => () => {} };
  const route = indexBarRoute(live ?? silent, restBarRoute(deps), deps);
  let subs = 0;
  chart.socket.subscribe = (key, listener) => route.subscribe(key, `s${++subs}`, listener);
  const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    chart,
    asked,
    run,
    async open(symbol: string, configs: IndicatorConfig[]) {
      for (const code of [STOCK, KOSPI, PEER]) {
        closed.set(code, bars(20, LOW));
        current.set(code, bar(20, LOW));
      }
      await chart.start(bars(20, LOW), configs, { symbol });
      await run(6_000);
    },
    hide() {
      hidden = true;
    },
    trade(symbol: string, next: Bar) {
      current.set(symbol, next);
    },
    async finish(symbol: string, last: Bar) {
      await run(last.t * 1000 + 60_000 - Date.now());
      closed.set(symbol, [...closed.get(symbol)!, last]);
      current.set(symbol, bar(21, last.c));
      if (symbol === STOCK) chart.server.bars = closed.get(symbol)!.slice();
    },
    askedFor(symbol: string) {
      return asked.filter((code) => code === symbol).length;
    },
  };
}

describe("숨은 탭에서 조회로 받는 차트", () => {
  test("켜진 알림이 있으면 봉 조회를 이어 가 막 끝난 봉에서 울린다", async () => {
    const shown = screen();
    await shown.open(STOCK, [indicator("golden")]);
    shown.hide();
    shown.trade(STOCK, bar(20, HIGH));
    await shown.run(20_000);
    await shown.finish(STOCK, bar(20, HIGH));
    await shown.run(30_000);
    expect(shown.chart.hitTimes()).toEqual([bar(20, HIGH).t]);
  });

  test("알림이 읽는 다른 종목의 봉도 이어 받아 그 값으로 판단한다", async () => {
    const shown = screen();
    await shown.open(STOCK, [indicator("peer")]);
    shown.hide();
    shown.trade(PEER, bar(20, HIGH));
    await shown.run(20_000);
    await shown.finish(PEER, bar(20, HIGH));
    await shown.finish(STOCK, bar(20, LOW));
    await shown.run(30_000);
    expect(shown.chart.hitTimes()).toEqual([bar(20, LOW).t]);
  });

  test.each([
    ["알림이 없는 지표", indicator("plain")],
    ["알림을 끈 지표", indicator("golden", { alertsOff: true })],
    ["숨긴 지표", indicator("golden", { visible: false })],
  ])("%s만 있으면 숨은 동안 묻지 않는다", async (_name, config) => {
    const shown = screen();
    await shown.open(STOCK, [config]);
    const before = shown.asked.length;
    shown.hide();
    await shown.run(120_000);
    expect(shown.asked.length).toBe(before);
  });

  test("숨은 채 알림을 끄면 조회를 멈추고 켜면 다시 묻는다", async () => {
    const shown = screen();
    await shown.open(STOCK, [indicator("golden")]);
    shown.hide();
    await shown.run(20_000);
    await shown.chart.apply([indicator("golden", { alertsOff: true })]);
    const off = shown.askedFor(STOCK);
    await shown.run(60_000);
    expect(shown.askedFor(STOCK)).toBe(off);
    await shown.chart.apply([indicator("golden")]);
    await shown.run(20_000);
    expect(shown.askedFor(STOCK)).toBeGreaterThan(off);
  });

  test("지수를 읽는 알림은 지수 봉 조회도 이어 간다", async () => {
    const shown = screen();
    await shown.open(STOCK, [indicator("market")]);
    shown.hide();
    shown.trade(KOSPI, bar(20, HIGH));
    await shown.run(20_000);
    await shown.finish(STOCK, bar(20, LOW));
    await shown.run(30_000);
    expect(shown.chart.hitTimes()).toEqual([bar(20, LOW).t]);
  });
});

test("숨은 탭에서는 켜진 알림이 읽는 지수 채널만 이어 받고, 켜고 끄면 바로 따른다", async () => {
  const feeds = createConnectedFeedHarness();
  const live: LiveIndexSource = { subscribe: (ref, handler) => feeds.feed.subscribe(ref, handler) };
  const shown = screen(live);
  const other = feeds.feed.subscribe({ channel: "index", venue: "combined", symbol: "IDX:101" as SymbolCode }, () => {});
  await feeds.flush();
  feeds.open();
  const sentFor = (type: FeedClientMessage["type"]) => feeds.sent().flatMap((message) => (message.type === type && "symbol" in message ? [message.symbol] : []));
  await shown.open(KOSPI, [indicator("golden")]);
  expect(sentFor("subscribe")).toEqual(["IDX:101", KOSPI]);
  shown.hide();
  feeds.hide();
  expect(sentFor("unsubscribe")).toEqual(["IDX:101"]);
  await shown.chart.apply([indicator("golden", { alertsOff: true })]);
  expect(sentFor("unsubscribe")).toEqual(["IDX:101", KOSPI]);
  await shown.chart.apply([indicator("golden")]);
  expect(sentFor("subscribe")).toEqual(["IDX:101", KOSPI, KOSPI]);
  other();
});
