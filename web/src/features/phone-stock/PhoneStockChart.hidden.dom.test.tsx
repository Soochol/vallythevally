// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { Period } from "../../api/generated/Period";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import type { BrokersState } from "../../api/generated/contract/BrokersState";
import type { FeedChannel } from "../../api/generated/contract/FeedChannel";
import type { FeedClientMessage } from "../../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../../api/generated/contract/FeedFrame";
import type { MinuteBar } from "../../api/generated/contract/MinuteBar";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { CellStatus } from "../../chart/ChartController";
import { KINDS } from "../../chart/indicators/kinds";
import { type ChartSettings, SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { HubFeed } from "../../feed/client";
import { encodeFeedFrame } from "../../feed/frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "../../feed/hub";
import { hubBarRoute, hubFeedRoute } from "../../feed/hubRoutes";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { TAB_HEARTBEAT_MS, type WorkerMessage } from "../../feed/protocol";
import { marketSocket } from "../../stores/realtime";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import {
  createScreenRegistry,
  PHONE_VISIBILITY_GRACE_MS,
  PhoneShell,
  type PhoneScreenProps,
  usePhoneShellStore,
} from "../phone-shell";

interface CrosshairMoveArg {
  time?: number;
  point?: { x: number; y: number };
  sourceEvent?: unknown;
}

vi.mock("../../chart/indicators/client", () => ({
  openIndicatorPort: () => ({ chart: 1, post: () => {}, close: () => {} }),
}));

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: (el: HTMLElement) => {
      const chartEl = document.createElement("div");
      el.append(chartEl);
      let chartOptions = {
        handleScroll: true,
        handleScale: true,
        layout: { fontSize: 12 },
        rightPriceScale: { minimumWidth: 72 },
        leftPriceScale: { minimumWidth: 72 },
      };
      const priceScale = {
        width: () => chartOptions.rightPriceScale.minimumWidth,
        applyOptions: () => {},
        options: () => ({ mode: 0, autoScale: true, invertScale: false, scaleMargins: { top: 0.08, bottom: 0.08 } }),
        getVisibleRange: () => ({ from: 100, to: 200 }),
      };
      const makePane = () => {
        const paneEl = document.createElement("div");
        chartEl.append(paneEl);
        return {
          setPreserveEmptyPane: () => {},
          setStretchFactor: () => {},
          getSeries: () => [],
          attachPrimitive: () => {},
          detachPrimitive: () => {},
          getHeight: () => 120,
          getHTMLElement: () => paneEl,
          priceScale: () => priceScale,
        };
      };
      const panes = [makePane()];
      const timeScale = {
        getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
        setVisibleLogicalRange: () => {},
        subscribeVisibleLogicalRangeChange: () => {},
        subscribeSizeChange: () => {},
        width: () => 360,
        height: () => 24,
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        timeToCoordinate: () => 100,
        logicalToCoordinate: () => 100,
        coordinateToTime: () => null,
        timeToIndex: () => 0,
        scrollPosition: () => 0,
        scrollToPosition: () => {},
      };
      const makeSeries = (_type?: unknown, _opts?: unknown, paneIndex = 0) => {
        while (panes.length <= paneIndex) panes.push(makePane());
        const ownerPane = panes[paneIndex]!;
        return {
          setData: () => {},
          update: () => {},
          applyOptions: () => {},
          priceFormatter: () => ({ format: String }),
          priceScale: () => priceScale,
          getPane: () => ownerPane,
          dataByIndex: () => null,
          barsInLogicalRange: () => null,
          priceToCoordinate: () => 100,
          createPriceLine: () => ({ applyOptions: () => {} }),
          removePriceLine: () => {},
          attachPrimitive: () => {},
          detachPrimitive: () => {},
          seriesOrder: () => 0,
          setSeriesOrder: () => {},
        };
      };
      return {
        chartElement: () => chartEl,
        panes: () => panes,
        addSeries: makeSeries,
        addCustomSeries: makeSeries,
        removeSeries: () => {},
        batchData: (change: () => void) => change(),
        applyOptions: (next: Partial<typeof chartOptions>) => {
          chartOptions = { ...chartOptions, ...next };
        },
        options: () => chartOptions,
        priceScale: () => priceScale,
        timeScale: () => timeScale,
        subscribeCrosshairMove: (_cb: (param: CrosshairMoveArg) => void) => {},
        takeScreenshot: () => document.createElement("canvas"),
        remove: () => {
          chartEl.remove();
        },
      };
    },
  };
});

import { createGatedChartSocket, PhoneStockChart } from "./PhoneStockChart";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const BAR0_SEC = Math.floor(Date.parse("2026-12-15T13:05:00+09:00") / 1000);
const BAR1_SEC = Math.floor(Date.parse("2026-12-15T13:06:00+09:00") / 1000);
const DAY0_SEC = Math.floor(Date.parse("2026-12-14T00:00:00Z") / 1000);
const DAY1_SEC = Math.floor(Date.parse("2026-12-15T00:00:00Z") / 1000);
const SYMBOL = "005930" as SymbolCode;

const MICRO_SETTINGS: ChartSettings = {
  ...SAVED_CHART_BASE_SETTINGS,
  visibleBars: 10,
  panels: [
    { id: "p-cvd", stretch: 1 },
    { id: "p-prog", stretch: 1 },
    { id: "p-broker", stretch: 1 },
    { id: "p-tape", stretch: 1 },
  ],
  indicators: [
    { id: "ind-cvd", spec: KINDS.tickCvd.defaults, panel: "p-cvd", visible: true, style: { colors: ["ind-1"], width: 2 } },
    { id: "ind-prog", spec: KINDS.programFlow.defaults, panel: "p-prog", visible: true, style: { colors: ["ind-2"], width: 2 } },
    { id: "ind-broker", spec: KINDS.foreignBrokerFlow.defaults, panel: "p-broker", visible: true, style: { colors: ["ind-3"], width: 2 } },
    { id: "ind-tape", spec: KINDS.tapeVelocity.defaults, panel: "p-tape", visible: true, style: { colors: ["ind-4"], width: 2 } },
  ],
};

const FRESH_WALL_SETTINGS: ChartSettings = {
  ...SAVED_CHART_BASE_SETTINGS,
  visibleBars: 10,
  panels: [],
  indicators: [
    { id: "ind-wall", spec: KINDS.freshWall.defaults, panel: "price", visible: true, style: { colors: ["down", "up"], width: 2 } },
  ],
};

const DAILY_PROGRAM_SETTINGS: ChartSettings = {
  ...SAVED_CHART_BASE_SETTINGS,
  visibleBars: 10,
  panels: [{ id: "p-prog", stretch: 1 }],
  indicators: [
    { id: "ind-prog", spec: KINDS.programFlow.defaults, panel: "p-prog", visible: true, style: { colors: ["ind-2"], width: 2 } },
  ],
};

let originalVisibilityState: PropertyDescriptor | undefined;
const cleanups: (() => void)[] = [];

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setupChartHub() {
  let now = START;
  let on: HubSocketEvents | null = null;
  const subscribedChannels = new Set<FeedChannel>();
  const unsubscribeCounts = new Map<FeedChannel, number>();
  const seqByChannel = new Map<FeedChannel, number>();
  const symbolIdByChannel: Record<string, number> = {
    bars: 1,
    trades: 2,
    program: 3,
    brokers: 4,
  };
  let lastMinuteBar: MinuteBar = {
    startMs: BAR1_SEC * 1000,
    open: 70_100,
    high: 70_200,
    low: 70_000,
    close: 70_150,
    volume: 100,
  };

  const nextSeq = (channel: FeedChannel): number => {
    const next = (seqByChannel.get(channel) ?? 0) + 1;
    seqByChannel.set(channel, next);
    return next;
  };

  const sendBinary = (frame: FeedFrame) => {
    const bytes = encodeFeedFrame(frame);
    on!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };

  const hub = new FeedHub({
    random: () => 0,
    connect: (_url, events) => {
      on = events;
      queueMicrotask(() => events.open());
      return {
        send: (text) => {
          const message = JSON.parse(text) as FeedClientMessage;
          if (message.type === "unsubscribe") {
            subscribedChannels.delete(message.channel);
            unsubscribeCounts.set(message.channel, (unsubscribeCounts.get(message.channel) ?? 0) + 1);
            return;
          }
          subscribedChannels.add(message.channel);
          const symbolId = symbolIdByChannel[message.channel] ?? 10;
          on!.text(
            JSON.stringify({
              type: "subscribed",
              channel: message.channel,
              venue: message.venue,
              symbol: message.symbol,
              symbolId,
              epoch: 1,
            }),
          );
          if (message.channel === "bars") {
            const resumed = message.resumeEpoch === 1 && message.resumeAfter !== undefined;
            sendBinary({
              kind: resumed ? "delta" : "snapshot",
              venue: "combined",
              symbol: symbolId,
              sequence: nextSeq("bars"),
              body: {
                channel: "bars",
                data: { coveredFromMs: BAR0_SEC * 1000, bars: [lastMinuteBar] },
              },
            });
          }
        },
        close: () => {},
      };
    },
    now: () => now,
    later: (run, ms) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
  });

  let toTab: (message: WorkerMessage) => void = () => {};
  const port: TabPort = { post: (message) => toTab(message) };
  const visListeners: (() => void)[] = [];
  let heartbeat = () => {};

  const hubFeed = new HubFeed(
    { post: (message) => hub.receive(port, message), listen: (handler) => void (toTab = handler) },
    async () => ({ url: "ws://hub.test", ticket: "t", holder: "account" }),
    {
      visible: () => document.visibilityState === "visible",
      onChange: (handler) => {
        visListeners.push(handler);
        document.addEventListener("visibilitychange", handler);
      },
      onLeave: () => {},
      every: (run) => {
        heartbeat = run;
      },
    },
  );
  marketSocket.routeFeeds(hubFeedRoute(hubFeed));
  marketSocket.routeBars(hubBarRoute(hubFeed));

  const emitTrade = (price: number, quantity: number, side: "buy" | "sell" = "buy") => {
    if (!subscribedChannels.has("trades")) return;
    const print: TradePrint = { atMs: now, price, quantity, side, venue: "krx", strengthCenti: 12_500 };
    sendBinary({
      kind: "delta",
      venue: "combined",
      symbol: symbolIdByChannel.trades!,
      sequence: nextSeq("trades"),
      body: { channel: "trades", data: [print] },
    });
  };

  const emitProgram = (netQty: number, netAmountMw: number) => {
    if (!subscribedChannels.has("program")) return;
    const row: ProgramRow = {
      atMs: now,
      price: 70_200,
      sellQty: 0,
      sellAmountMw: 0,
      buyQty: netQty,
      buyAmountMw: netAmountMw,
      netQty,
      netQtyChange: 500,
      netAmountMw,
      netAmountChangeMw: 100,
    };
    sendBinary({
      kind: "delta",
      venue: "combined",
      symbol: symbolIdByChannel.program!,
      sequence: nextSeq("program"),
      body: { channel: "program", data: [row] },
    });
  };

  const emitBrokers = (foreignNet: number) => {
    if (!subscribedChannels.has("brokers")) return;
    const data: BrokersState = {
      atMs: now,
      sells: [{ code: "030", name: "키움증권", cumulativeQty: 500, changeQty: 100 }],
      buys: [{ code: "036", name: "JP모간", cumulativeQty: foreignNet, changeQty: 500 }],
      foreignNet,
      foreignChange: 500,
    };
    sendBinary({
      kind: "delta",
      venue: "combined",
      symbol: symbolIdByChannel.brokers!,
      sequence: nextSeq("brokers"),
      body: { channel: "brokers", data },
    });
  };

  const emitBar = (close: number) => {
    lastMinuteBar = { ...lastMinuteBar, close, high: Math.max(lastMinuteBar.high, close), volume: lastMinuteBar.volume + 50 };
    if (!subscribedChannels.has("bars")) return;
    sendBinary({
      kind: "delta",
      venue: "combined",
      symbol: symbolIdByChannel.bars!,
      sequence: nextSeq("bars"),
      body: {
        channel: "bars",
        data: { coveredFromMs: BAR0_SEC * 1000, bars: [lastMinuteBar] },
      },
    });
  };

  const advance = async (seconds: number, onTick?: (second: number) => void) => {
    for (let s = 1; s <= seconds; s++) {
      now += 1000;
      await vi.advanceTimersByTimeAsync(1000);
      onTick?.(s);
      if (s % (TAB_HEARTBEAT_MS / 1000) === 0) {
        heartbeat();
        hub.sweep();
      }
    }
  };

  cleanups.push(() => {
    for (const handler of visListeners) document.removeEventListener("visibilitychange", handler);
  });

  return {
    hub,
    subscribedChannels,
    unsubscribeCounts,
    emitTrade,
    emitProgram,
    emitBrokers,
    emitBar,
    advance,
  };
}

function stubChartFetches(period: Period = "1m") {
  const counts = {
    bars: 0,
    tickCvd: 0,
    programSeries: 0,
    foreignBrokerSeries: 0,
    tapeVelocity: 0,
    freshWalls: 0,
  };
  const firstT = period === "D" ? DAY0_SEC : BAR0_SEC;
  const secondT = period === "D" ? DAY1_SEC : BAR1_SEC;
  const bars: Bar[] = [
    { t: firstT, o: 70_000, h: 70_100, l: 69_900, c: 70_050, v: 500 },
    { t: secondT, o: 70_050, h: 70_200, l: 70_000, c: 70_150, v: 400 },
  ];
  const barsPage: BarsPage = {
    symbol: SYMBOL,
    venue: "combined",
    period,
    bars,
    current: null,
    nextBefore: null,
    seq: null,
  };
  const tickCvdPage: TickCvdPage = {
    symbol: SYMBOL,
    period,
    state: "ready",
    points: [{ t: firstT, whaleNetMillionWon: 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 10 }],
  };
  const programPage: ProgramSeriesPage = {
    symbol: SYMBOL,
    period,
    state: "ready",
    points: [
      {
        t: firstT,
        netBuyAmountMillionWon: 500,
        netBuyQty: 7_000,
        buyAmountMillionWon: 500,
        sellAmountMillionWon: 0,
        programSharePct: null,
      },
    ],
  };
  const brokerPage: ForeignBrokerSeriesPage = {
    symbol: SYMBOL,
    period,
    state: "ready",
    points: [{ t: firstT, foreignEstNetQty: 1_000, top5ForeignNetQty: 1_000 }],
  };
  const tapePage: TapeVelocityPage = {
    symbol: SYMBOL,
    period,
    state: "ready",
    points: [{ t: firstT, tps: 2, turnoverMillionWon: 50, buyRatioPct: 60, strength: 110 }],
  };
  const freshWallsPage: FreshWallsPage = {
    symbol: SYMBOL,
    date: "20261215",
    source: "flow",
    windowMs: 600_000,
    walls: [],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/bars")) {
        counts.bars++;
        return jsonResponse(barsPage);
      }
      if (url.includes("/tick-cvd")) {
        counts.tickCvd++;
        return jsonResponse(tickCvdPage);
      }
      if (url.includes("/program-series")) {
        counts.programSeries++;
        return jsonResponse(programPage);
      }
      if (url.includes("/foreign-broker-series")) {
        counts.foreignBrokerSeries++;
        return jsonResponse(brokerPage);
      }
      if (url.includes("/tape-velocity")) {
        counts.tapeVelocity++;
        return jsonResponse(tapePage);
      }
      if (url.includes("/fresh-walls")) {
        counts.freshWalls++;
        return jsonResponse(freshWallsPage);
      }
      return jsonResponse({}, 404);
    }),
  );

  return counts;
}

beforeEach(() => {
  originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  installDomShims();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(document, "fonts", {
    value: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
    configurable: true,
  });
  vi.useFakeTimers();
  vi.setSystemTime(START);
  setDocumentVisibility("visible");
  usePhoneShellStore.setState({ symbol: SYMBOL, period: "1m" });
});

resetDomAfterEach();

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  marketSocket.routeFeeds(null);
  marketSocket.routeBars(null);
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("휴대폰 종목 차트 가린 탭 구독 정책", () => {
  test("1분봉 미세지표가 켜진 상태에서 50초 가렸다 복귀하면 봉 구독은 이어지고 봉을 한 번 재조회하며 누적 피드와 지표값은 무효화 없이 보존된다", async () => {
    const fetches = stubChartFetches();
    const harness = setupChartHub();

    function ChartScreen({ active, liveActive }: PhoneScreenProps) {
      const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
      return (
        <PhoneStockChart
          symbol={SYMBOL}
          period="1m"
          chartSettings={MICRO_SETTINGS}
          priceAlerts={[]}
          info={undefined}
          active={active}
          liveActive={liveActive}
          drawingEditable={false}
          status={status}
          onStatus={setStatus}
          source={null}
          onSource={() => {}}
          onOpenSearch={() => {}}
          onOpenIndicators={() => {}}
          onSwitchToDaily={() => {}}
        />
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: ChartScreen }),
    });

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/?screen=stock&code=${SYMBOL}`]}>
          <PhoneShell page="workspace" registry={registry} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(harness.subscribedChannels.has("bars")).toBe(true);
    expect(harness.subscribedChannels.has("trades")).toBe(true);
    expect(harness.subscribedChannels.has("program")).toBe(true);
    expect(harness.subscribedChannels.has("brokers")).toBe(true);
    expect(fetches.bars).toBe(1);
    expect(fetches.tickCvd).toBe(1);
    expect(fetches.programSeries).toBe(1);
    expect(fetches.foreignBrokerSeries).toBe(1);
    expect(fetches.tapeVelocity).toBe(1);

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(50, (second) => {
        if (second === 10) {
          harness.emitTrade(100_000, 2_000, "buy");
          harness.emitProgram(20_000, 1_500);
          harness.emitBrokers(5_500);
        }
        if (second === 30) {
          harness.emitTrade(100_000, 3_000, "buy");
          harness.emitProgram(40_000, 3_500);
          harness.emitBrokers(9_200);
        }
      });
    });

    expect(harness.subscribedChannels.has("bars")).toBe(true);
    expect(harness.unsubscribeCounts.get("bars") ?? 0).toBe(0);
    expect(harness.subscribedChannels.has("trades")).toBe(true);
    expect(harness.subscribedChannels.has("program")).toBe(true);
    expect(harness.subscribedChannels.has("brokers")).toBe(true);
    expect(harness.unsubscribeCounts.get("trades") ?? 0).toBe(0);
    expect(harness.unsubscribeCounts.get("program") ?? 0).toBe(0);
    expect(harness.unsubscribeCounts.get("brokers") ?? 0).toBe(0);

    await act(async () => {
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
      harness.emitBar(70_300);
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(harness.subscribedChannels.has("bars")).toBe(true);
    expect(fetches.bars).toBe(2);
    expect(fetches.tickCvd).toBe(1);
    expect(fetches.programSeries).toBe(1);
    expect(fetches.foreignBrokerSeries).toBe(1);
    expect(fetches.tapeVelocity).toBe(1);

    const legendText = container.textContent ?? "";
    expect(legendText).toContain("+35.00억");
    expect(legendText).toContain("+9,200주");
    expect(legendText).toContain("+6.00억");
    expect(legendText).toContain("125.0%");
  });

  test("비배경 micro 구독은 가린 탭 5초 유예 후 닫히고 bars는 이어지며 복귀 시 게이트 전환에 맞는 재조회 신호를 돌려준다", () => {
    const openCounts = new Map<string, number>();
    const closeCounts = new Map<string, number>();
    const liveKinds = new Set<string>();

    const track = (key: string) => {
      openCounts.set(key, (openCounts.get(key) ?? 0) + 1);
      liveKinds.add(key);
      return () => {
        closeCounts.set(key, (closeCounts.get(key) ?? 0) + 1);
        liveKinds.delete(key);
      };
    };

    const base: MarketSocketLike = {
      subscribe: (key) => track(`bars:${key.symbol}`),
      subscribeFeed: (request) => track(request.kind),
      watch: () => () => {},
      setWatch: () => {},
      onQuotes: () => () => {},
    };

    const gated = createGatedChartSocket(base, { active: true, live: true });
    gated.socket.subscribe({ symbol: SYMBOL, venue: "combined", period: "1m" }, () => {});
    gated.socket.subscribeFeed({ symbol: SYMBOL, kind: "trades", venue: "combined" }, () => {});
    gated.socket.subscribeFeed({ symbol: SYMBOL, kind: "program" }, () => {});
    gated.socket.subscribeFeed({ symbol: SYMBOL, kind: "brokers" }, () => {});
    gated.socket.subscribeFeed({ symbol: SYMBOL, kind: "micro" }, () => {});

    expect(liveKinds.has(`bars:${SYMBOL}`)).toBe(true);
    expect(liveKinds.has("micro")).toBe(true);

    expect(gated.setGate({ active: true, live: false })).toBe("none");
    expect(liveKinds.has(`bars:${SYMBOL}`)).toBe(true);
    expect(closeCounts.get(`bars:${SYMBOL}`) ?? 0).toBe(0);
    expect(liveKinds.has("micro")).toBe(false);
    expect(closeCounts.get("micro")).toBe(1);
    expect(liveKinds.has("trades")).toBe(true);
    expect(liveKinds.has("program")).toBe(true);
    expect(liveKinds.has("brokers")).toBe(true);

    expect(gated.setGate({ active: true, live: true })).toBe("live");
    expect(liveKinds.has(`bars:${SYMBOL}`)).toBe(true);
    expect(openCounts.get(`bars:${SYMBOL}`)).toBe(1);
    expect(liveKinds.has("micro")).toBe(true);
    expect(openCounts.get("micro")).toBe(2);
    expect(openCounts.get("trades")).toBe(1);
    expect(openCounts.get("program")).toBe(1);
    expect(openCounts.get("brokers")).toBe(1);

    expect(gated.setGate({ active: false, live: false })).toBe("none");
    expect(liveKinds.size).toBe(0);

    expect(gated.setGate({ active: true, live: true })).toBe("active");
    expect(liveKinds.size).toBe(5);

    expect(gated.setGate({ active: false, live: false })).toBe("none");
    expect(liveKinds.size).toBe(0);

    expect(gated.setGate({ active: true, live: false })).toBe("none");
    expect(liveKinds.has("trades")).toBe(true);
    expect(liveKinds.has("program")).toBe(true);
    expect(liveKinds.has("brokers")).toBe(true);
    expect(liveKinds.has(`bars:${SYMBOL}`)).toBe(true);
    expect(liveKinds.has("micro")).toBe(false);

    expect(gated.setGate({ active: true, live: true })).toBe("active");
    expect(liveKinds.size).toBe(5);
  });

  test("active가 false가 되면 모든 구독을 즉시 해제하고 다시 active가 되면 재구독과 /bars 재조회를 수행한다", async () => {
    const fetches = stubChartFetches();
    const harness = setupChartHub();

    function ToggleChartHarness() {
      const [active, setActive] = useState(true);
      const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
      return (
        <>
          <button type="button" onClick={() => setActive((prev) => !prev)}>
            화면 활성 전환
          </button>
          <PhoneStockChart
            symbol={SYMBOL}
            period="1m"
            chartSettings={MICRO_SETTINGS}
            priceAlerts={[]}
            info={undefined}
            active={active}
            liveActive={active}
            drawingEditable={false}
            status={status}
            onStatus={setStatus}
            source={null}
            onSource={() => {}}
            onOpenSearch={() => {}}
            onOpenIndicators={() => {}}
            onSwitchToDaily={() => {}}
          />
        </>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ToggleChartHarness />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(harness.hub.upstreamCount()).toBe(4);
    expect(fetches.bars).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "화면 활성 전환" }));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(harness.hub.upstreamCount()).toBe(0);
    expect(harness.subscribedChannels.size).toBe(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "화면 활성 전환" }));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(harness.hub.upstreamCount()).toBe(4);
    expect(harness.subscribedChannels.has("bars")).toBe(true);
    expect(harness.subscribedChannels.has("trades")).toBe(true);
    expect(harness.subscribedChannels.has("program")).toBe(true);
    expect(harness.subscribedChannels.has("brokers")).toBe(true);
    expect(fetches.bars).toBe(2);
  });

  test("1분봉 새 호가 벽이 켜진 상태에서 탭을 5초 넘게 가리면 micro 구독이 닫히고 복귀 시 다시 구독한다", async () => {
    const fetches = stubChartFetches("1m");
    const harness = setupChartHub();

    const originalSubscribeFeed = marketSocket.subscribeFeed.bind(marketSocket);
    let microOpen = 0;
    let microClose = 0;
    let microActive = 0;
    vi.spyOn(marketSocket, "subscribeFeed").mockImplementation((request, handler) => {
      const stop = originalSubscribeFeed(request, handler);
      if (request.kind === "micro") {
        microOpen++;
        microActive++;
        return () => {
          microActive--;
          microClose++;
          stop();
        };
      }
      return stop;
    });

    function FreshWallScreen({ active, liveActive }: PhoneScreenProps) {
      const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
      return (
        <PhoneStockChart
          symbol={SYMBOL}
          period="1m"
          chartSettings={FRESH_WALL_SETTINGS}
          priceAlerts={[]}
          info={undefined}
          active={active}
          liveActive={liveActive}
          drawingEditable={false}
          status={status}
          onStatus={setStatus}
          source={null}
          onSource={() => {}}
          onOpenSearch={() => {}}
          onOpenIndicators={() => {}}
          onSwitchToDaily={() => {}}
        />
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: FreshWallScreen }),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/?screen=stock&code=${SYMBOL}`]}>
          <PhoneShell page="workspace" registry={registry} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(fetches.freshWalls).toBe(1);
    expect(microOpen).toBe(1);
    expect(microActive).toBe(1);
    expect(microClose).toBe(0);

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(Math.ceil(PHONE_VISIBILITY_GRACE_MS / 1000) + 1);
    });

    expect(microActive).toBe(0);
    expect(microClose).toBe(1);

    await act(async () => {
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(microActive).toBe(1);
    expect(microOpen).toBe(2);
  });

  test("일봉 프로그램 수급 지표는 탭을 5초 넘게 가렸다 복귀하면 /program-series를 다시 조회해 갱신한다", async () => {
    usePhoneShellStore.setState({ symbol: SYMBOL, period: "D" });
    const fetches = stubChartFetches("D");
    const harness = setupChartHub();

    function DailyProgramScreen({ active, liveActive }: PhoneScreenProps) {
      const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
      return (
        <PhoneStockChart
          symbol={SYMBOL}
          period="D"
          chartSettings={DAILY_PROGRAM_SETTINGS}
          priceAlerts={[]}
          info={undefined}
          active={active}
          liveActive={liveActive}
          drawingEditable={false}
          status={status}
          onStatus={setStatus}
          source={null}
          onSource={() => {}}
          onOpenSearch={() => {}}
          onOpenIndicators={() => {}}
          onSwitchToDaily={() => {}}
        />
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const registry = createScreenRegistry({
      "../phone-stock/screen.tsx": async () => ({ default: DailyProgramScreen }),
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/?screen=stock&code=${SYMBOL}`]}>
          <PhoneShell page="workspace" registry={registry} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(fetches.bars).toBeGreaterThanOrEqual(1);
    expect(fetches.programSeries).toBe(1);
    const barsBeforeHide = fetches.bars;

    await act(async () => {
      setDocumentVisibility("hidden");
      await harness.advance(Math.ceil(PHONE_VISIBILITY_GRACE_MS / 1000) + 1);
    });

    await act(async () => {
      setDocumentVisibility("visible");
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(fetches.bars).toBeGreaterThan(barsBeforeHide);
    expect(fetches.programSeries).toBe(2);
  });

  test("active가 false인 상태에서 symbol이 바뀌어도 /bars와 지표 REST 조회를 보내지 않고 다시 active가 되면 새 종목을 한 번 조회한다", async () => {
    const fetches = stubChartFetches("1m");
    const harness = setupChartHub();

    function HiddenSymbolSwitchHarness() {
      const [active, setActive] = useState(true);
      const [symbol, setSymbol] = useState<SymbolCode>(SYMBOL);
      const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
      return (
        <>
          <button type="button" onClick={() => setActive((prev) => !prev)}>
            활성 전환
          </button>
          <button type="button" onClick={() => setSymbol("000660" as SymbolCode)}>
            종목 전환
          </button>
          <PhoneStockChart
            symbol={symbol}
            period="1m"
            chartSettings={MICRO_SETTINGS}
            priceAlerts={[]}
            info={undefined}
            active={active}
            liveActive={active}
            drawingEditable={false}
            status={status}
            onStatus={setStatus}
            source={null}
            onSource={() => {}}
            onOpenSearch={() => {}}
            onOpenIndicators={() => {}}
            onSwitchToDaily={() => {}}
          />
        </>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <HiddenSymbolSwitchHarness />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(fetches.bars).toBe(1);
    expect(fetches.tickCvd).toBe(1);
    expect(fetches.programSeries).toBe(1);
    expect(fetches.foreignBrokerSeries).toBe(1);
    expect(fetches.tapeVelocity).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(harness.hub.upstreamCount()).toBe(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "종목 전환" }));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(fetches.bars).toBe(1);
    expect(fetches.tickCvd).toBe(1);
    expect(fetches.programSeries).toBe(1);
    expect(fetches.foreignBrokerSeries).toBe(1);
    expect(fetches.tapeVelocity).toBe(1);
    expect(harness.hub.upstreamCount()).toBe(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "활성 전환" }));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(fetches.bars).toBe(2);
    expect(fetches.tickCvd).toBe(2);
    expect(fetches.programSeries).toBe(2);
    expect(fetches.foreignBrokerSeries).toBe(2);
    expect(fetches.tapeVelocity).toBe(2);
  });
});
