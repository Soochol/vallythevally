import type { IChartApi, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FreshWall } from "../../api/generated/FreshWall";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { MicroEvent } from "../../api/generated/MicroEvent";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteTotalsPage } from "../../api/generated/QuoteTotalsPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { FeedEvent, FeedRequest } from "../../api/socket";
import type { ShownVenue } from "../../lib/venue";
import { FreshWallOverlay } from "../quotes/freshWalls";
import type { IndicatorConfig } from "../settings";
import type { ThemeTokens } from "../theme";
import { toChartTime } from "../time";
import { freshWallStateMessage, QuoteIndicatorController, quoteStateMessage } from "./quoteFamily";

const TOKENS = { text2: "text2", up: "#FF6B78", down: "#5B9BFF" } as unknown as ThemeTokens;
const T0 = Date.parse("2026-11-25T09:00:00+09:00") / 1000;
const bar = (minute: number): Bar => ({ t: (T0 + minute * 60) as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 });

const TOTALS_CONFIG: IndicatorConfig = {
  id: "totals",
  spec: { kind: "quoteTotals", unit: "shares" },
  panel: "quotes",
  visible: true,
  style: { colors: ["ind-1"], width: 1 },
};

const DEPTH_CONFIG: IndicatorConfig = {
  id: "depth",
  spec: { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false },
  panel: "price",
  visible: true,
  style: { colors: ["down", "up"], width: 1 },
};

function fakeSeries() {
  const events: string[] = [];
  const api = {
    attachPrimitive: vi.fn(() => events.push("attach")),
    detachPrimitive: vi.fn(() => events.push("detach")),
  } as unknown as ISeriesApi<SeriesType, Time>;
  return { api, events };
}

describe("QuoteIndicatorController", () => {
  it("single-sources quote status messages across totals and depth", () => {
    expect(quoteStateMessage("disabled")).toBe("수집 폴더 미설정");
    expect(quoteStateMessage("notCollected")).toBe("수집하지 않는 종목");
    expect(quoteStateMessage("failed")).toBe("호가 자료 조회 실패");
    expect(quoteStateMessage("ready")).toBeNull();
    expect(quoteStateMessage("loading")).toBeNull();
  });

  it("detaches heatmap primitive before reattaching on main series replacement", () => {
    const first = fakeSeries();
    const second = fakeSeries();
    const controller = new QuoteIndicatorController({
      bars: () => [],
      tokens: () => TOKENS,
      configs: () => [],
      onTotalsChanged: () => {},
      onDepthChanged: () => {},
    });

    controller.attachMainSeries(first.api);
    expect(first.events).toEqual(["attach", "attach"]);

    controller.detachMainSeries(first.api);
    controller.attachMainSeries(second.api);
    expect(first.events).toEqual(["attach", "attach", "detach", "detach"]);
    expect(second.events).toEqual(["attach", "attach"]);

    controller.dispose();
    expect(second.events).toEqual(["attach", "attach", "detach", "detach"]);
  });

  it("opens and covers quote feeds automatically when target and bars are set", async () => {
    const totalsFetch = vi.fn(async (): Promise<QuoteTotalsPage> => ({ status: "ok", points: [{ t: T0 as UnixSeconds, ask: 100, bid: 200 }], gaps: [] } as never));
    const depthFetch = vi.fn(async (): Promise<QuoteDepthPage> => ({ status: "ok", points: [], gaps: [] } as never));
    const onTotalsChanged = vi.fn();
    const onDepthChanged = vi.fn();
    let configs: IndicatorConfig[] = [TOTALS_CONFIG, DEPTH_CONFIG];
    const bars = [bar(0), bar(1), bar(2)];

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => configs,
        onTotalsChanged,
        onDepthChanged,
      },
      { fetchQuoteTotals: totalsFetch, fetchQuoteDepth: depthFetch, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(totalsFetch).toHaveBeenCalledTimes(1);
    expect(depthFetch).toHaveBeenCalledTimes(1);

    configs = [];
    controller.syncFeeds();
    expect(controller.totalsView()).toBeNull();
    expect(controller.depthView("depth")).toBeUndefined();

    controller.dispose();
  });

  it("loads micro events only when showSpoof or showIceberg is enabled and surfaces hover detail", async () => {
    const depthFetch = vi.fn(async (): Promise<QuoteDepthPage> => ({
      symbol: "005930",
      venue: "combined",
      period: "1m",
      source: "priceMax",
      days: [{ date: "20261125", state: "ready" }],
      points: [{ t: T0 as UnixSeconds, asks: [[70_100, 1_000]], bids: [[70_000, 1_000]] }],
      gaps: [],
    } as never));
    const microFetch = vi.fn(async () => ({
      symbol: "005930",
      date: "20261125",
      source: "flow" as const,
      events: [
        {
          recvMs: (T0 + 15) * 1000,
          kind: "spoof_cancel" as const,
          side: "ask" as const,
          priceWon: 70_100,
          cancelledOrAbsorbedQty: 2_000,
          displayedQty: 2_500,
          executedQty: 100,
          ratioBps: 9_500,
        },
      ],
    }));
    const onDepthChanged = vi.fn();
    let configs: IndicatorConfig[] = [DEPTH_CONFIG];
    const bars = [bar(0), bar(1)];

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => configs,
        onTotalsChanged: () => {},
        onDepthChanged,
      },
      { fetchQuoteDepth: depthFetch, fetchMicroEvents: microFetch, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(microFetch).toHaveBeenCalledTimes(0);

    const enabledConfig: IndicatorConfig = {
      ...DEPTH_CONFIG,
      spec: { ...DEPTH_CONFIG.spec, kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, showSpoof: true },
    };
    configs = [enabledConfig];
    controller.syncFeeds();
    expect(microFetch).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      const row = controller.depthRow(enabledConfig, T0 as UnixSeconds, TOKENS);
      expect(row.values.some((v) => v.text.includes("허수 취소 95%"))).toBe(true);
    });

    controller.dispose();
  });

  it("loads historical bar dates instead of hardcoding today and fetches newly scrolled dates", async () => {
    const prevDayT0 = Date.parse("2026-11-24T09:00:00+09:00") / 1000;
    const earlierDayT0 = Date.parse("2026-11-23T09:00:00+09:00") / 1000;
    const depthFetch = vi.fn(async (): Promise<QuoteDepthPage> => ({
      symbol: "005930",
      venue: "combined",
      period: "1m",
      source: "priceMax",
      days: [{ date: "20261124", state: "ready" }],
      points: [{ t: prevDayT0 as UnixSeconds, asks: [[70_100, 1_000]], bids: [[70_000, 1_000]] }],
      gaps: [],
    } as never));
    const microFetch = vi.fn(async (_symbol: string, date: string) => ({
      symbol: "005930",
      date,
      source: "store" as const,
      events: date === "20261124"
        ? [{
            recvMs: (prevDayT0 + 20) * 1000,
            kind: "spoof_cancel" as const,
            side: "ask" as const,
            priceWon: 70_100,
            cancelledOrAbsorbedQty: 3_000,
            displayedQty: 3_500,
            executedQty: 100,
            ratioBps: 9_600,
          }]
        : [],
    }));
    const subscribeFeed = vi.fn(() => vi.fn());
    const enabledConfig: IndicatorConfig = {
      ...DEPTH_CONFIG,
      spec: { ...DEPTH_CONFIG.spec, kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, showSpoof: true },
    };
    let bars: Bar[] = [{ t: prevDayT0 as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 }];

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [enabledConfig],
        onTotalsChanged: () => {},
        onDepthChanged: () => {},
      },
      { fetchQuoteDepth: depthFetch, fetchMicroEvents: microFetch, subscribeFeed, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(microFetch.mock.calls.map((call) => call[1])).toEqual(["20261124"]);
    expect(subscribeFeed).toHaveBeenCalledTimes(0);

    await vi.waitFor(() => {
      const row = controller.depthRow(enabledConfig, prevDayT0 as UnixSeconds, TOKENS);
      expect(row.values.some((v) => v.text.includes("허수 취소 96%"))).toBe(true);
    });

    bars = [{ t: earlierDayT0 as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 }, ...bars];
    controller.cover(bars);
    expect(microFetch.mock.calls.map((call) => call[1])).toEqual(["20261124", "20261123"]);

    controller.dispose();
  });

  it("receives live intraday micro events over WS, refetches on resync, and unsubscribes on dispose", async () => {
    const depthFetch = vi.fn(async (): Promise<QuoteDepthPage> => ({
      symbol: "005930",
      venue: "combined",
      period: "1m",
      source: "priceMax",
      days: [{ date: "20261125", state: "ready" }],
      points: [{ t: T0 as UnixSeconds, asks: [[70_100, 1_000]], bids: [[70_000, 1_000]] }],
      gaps: [],
    } as never));
    const microFetch = vi.fn(async (_symbol: string, date: string) => ({
      symbol: "005930",
      date,
      source: "flow" as const,
      events: [] as MicroEvent[],
    }));
    const unsub = vi.fn();
    let feedHandler: ((m: FeedEvent) => void) | null = null;
    const subscribeFeed = vi.fn((_req: FeedRequest, handler: (m: FeedEvent) => void) => {
      feedHandler = handler;
      return unsub;
    });
    const enabledConfig: IndicatorConfig = {
      ...DEPTH_CONFIG,
      spec: { ...DEPTH_CONFIG.spec, kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, showIceberg: true },
    };
    const bars = [bar(0), bar(1)];

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [enabledConfig],
        onTotalsChanged: () => {},
        onDepthChanged: () => {},
      },
      { fetchQuoteDepth: depthFetch, fetchMicroEvents: microFetch, subscribeFeed, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(subscribeFeed).toHaveBeenCalledTimes(1);
    expect(microFetch).toHaveBeenCalledTimes(1);

    feedHandler!({
      type: "feed_micro",
      sub: "s1",
      event: {
        recvMs: (T0 + 70) * 1000,
        kind: "iceberg_absorb",
        side: "bid",
        priceWon: 70_000,
        cancelledOrAbsorbedQty: 1_800,
        displayedQty: 1_000,
        executedQty: 1_800,
        ratioBps: 18_000,
      },
    });
    await vi.waitFor(() => {
      const row = controller.depthRow(enabledConfig, bar(1).t, TOKENS);
      expect(row.values.some((v) => v.text.includes("아이스버그 1.8x"))).toBe(true);
    });

    feedHandler!({ type: "resync" });
    expect(microFetch).toHaveBeenCalledTimes(2);

    controller.dispose();
    expect(unsub).toHaveBeenCalledTimes(1);
  });

  it("loads fresh walls per bar date with the configured window and merges live changes by side, prices, and birth", async () => {
    const wallConfig: IndicatorConfig = {
      id: "walls",
      spec: { kind: "freshWall", display: "number", windowMin: 20, showAsk: true, showBid: true, maxOpacity: 0.6 },
      panel: "price",
      visible: true,
      style: { colors: ["down", "up"], width: 1 },
    };
    const wall = (over: Partial<FreshWall>): FreshWall => ({
      id: 1,
      side: "ask",
      lowWon: 18_370,
      highWon: 18_390,
      bornMs: (T0 + 30) * 1000,
      addedFromMs: (T0 + 20) * 1000,
      addedToMs: (T0 + 20) * 1000,
      qty: 7_000,
      peakQty: 7_000,
      levelMedianQty: 500,
      ...over,
    });
    const wallFetch = vi.fn(async (_symbol: string, date: string, windowMin: number): Promise<FreshWallsPage> => ({
      symbol: "005930",
      date,
      source: "flow",
      windowMs: windowMin === 20 ? 600_000 : windowMin * 60_000,
      walls: [{ wall: wall({}), endedMs: null, points: [{ recvMs: (T0 + 30) * 1000, qty: 7_000 }] }],
    }));
    let feedHandler: ((m: FeedEvent) => void) | null = null;
    const unsub = vi.fn();
    const subscribeFeed = vi.fn((_req: FeedRequest, handler: (m: FeedEvent) => void) => {
      feedHandler = handler;
      return unsub;
    });
    const onDepthChanged = vi.fn();
    const bars = [bar(0), bar(1), bar(2)];
    const controller = new QuoteIndicatorController(
      { bars: () => bars, tokens: () => TOKENS, configs: () => [wallConfig], onTotalsChanged: () => {}, onDepthChanged },
      { fetchFreshWalls: wallFetch, subscribeFeed, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(wallFetch).toHaveBeenCalledWith("005930", "20261125", 20, expect.any(AbortSignal));
    expect(controller.freshWallState(wallConfig)).toBe("loading");
    expect(controller.freshWallRow(wallConfig, bar(1).t, TOKENS).state).toBe("pending");
    await vi.waitFor(() => expect(controller.freshWallState(wallConfig)).toBe("ready"));
    expect(onDepthChanged).toHaveBeenCalled();

    const row = controller.freshWallRow(wallConfig, bar(1).t, TOKENS);
    expect(row.state).toBe("ok");
    expect(row.values[0]!.text).toContain("매도벽 18,370~18,390 +");
    expect(row.values[0]!.text).toContain("분치");
    expect(row.values.at(-1)!.text).toBe("이 날은 10분 기준");

    feedHandler!({ type: "feed_fresh_wall", sub: "s1", change: { recvMs: (T0 + 90) * 1000, kind: "changed", wall: wall({ id: 77, bornMs: (T0 + 31) * 1000, qty: 9_000, peakQty: 9_000 }) } });
    feedHandler!({ type: "feed_fresh_wall", sub: "s1", change: { recvMs: (T0 + 95) * 1000, kind: "appeared", wall: wall({ id: 78, side: "bid", lowWon: 18_300, highWon: 18_300, bornMs: (T0 + 95) * 1000, qty: 4_000, peakQty: 4_000 }) } });
    const merged = controller.freshWallRow(wallConfig, bar(1).t, TOKENS);
    expect(merged.values[0]!.text).toContain("+9,000");
    expect(merged.values[1]!.text).toContain("매수벽 18,300 +4,000");

    feedHandler!({ type: "feed_fresh_wall", sub: "s1", change: { recvMs: (T0 + 100) * 1000, kind: "ended", wall: wall({ id: 77, bornMs: (T0 + 31) * 1000, qty: 0, peakQty: 9_000 }) } });
    const afterEnd = controller.freshWallRow(wallConfig, bar(2).t, TOKENS);
    expect(afterEnd.values.some((v) => v.text.startsWith("매도벽"))).toBe(false);

    feedHandler!({ type: "resync" });
    expect(wallFetch).toHaveBeenCalledTimes(2);

    controller.dispose();
    expect(unsub).toHaveBeenCalledTimes(1);
  });

  it("reports empty and failed fresh wall states and hides when the config is hidden", async () => {
    const wallConfig: IndicatorConfig = {
      id: "walls",
      spec: { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: false, maxOpacity: 0.6 },
      panel: "price",
      visible: true,
      style: { colors: ["down", "up"], width: 1 },
    };
    const empty = vi.fn(async (_s: string, date: string): Promise<FreshWallsPage> => ({ symbol: "005930", date, source: "none", windowMs: 600_000, walls: [] }));
    const controller = new QuoteIndicatorController(
      { bars: () => [bar(0)], tokens: () => TOKENS, configs: () => [wallConfig], onTotalsChanged: () => {}, onDepthChanged: () => {} },
      { fetchFreshWalls: empty, subscribeFeed: () => () => {}, now: () => (T0 + 86_400 * 3) as UnixSeconds },
    );
    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    await vi.waitFor(() => expect(controller.freshWallState(wallConfig)).toBe("empty"));
    expect(controller.freshWallRow(wallConfig, bar(0).t, TOKENS).values[0]!.text).toBe("수집 자료 없음");
    expect(controller.freshWallRow({ ...wallConfig, visible: false }, bar(0).t, TOKENS).state).toBe("hidden");
    controller.dispose();

    const failing = vi.fn(async (): Promise<FreshWallsPage> => {
      throw new Error("boom");
    });
    const failed = new QuoteIndicatorController(
      { bars: () => [bar(0)], tokens: () => TOKENS, configs: () => [wallConfig], onTotalsChanged: () => {}, onDepthChanged: () => {} },
      { fetchFreshWalls: failing, subscribeFeed: () => () => {}, now: () => (T0 + 86_400 * 3) as UnixSeconds },
    );
    failed.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    await vi.waitFor(() => expect(failed.freshWallState(wallConfig)).toBe("failed"));
    expect(freshWallStateMessage("failed")).toBe("호가 벽 조회 실패");
    failed.dispose();
  });

  it("does not load fresh walls for daily periods or index symbols", () => {
    const wallFetch = vi.fn();
    const wallConfig: IndicatorConfig = {
      id: "walls",
      spec: { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
      panel: "price",
      visible: true,
      style: { colors: ["down", "up"], width: 1 },
    };
    const controller = new QuoteIndicatorController(
      { bars: () => [bar(0)], tokens: () => TOKENS, configs: () => [wallConfig], onTotalsChanged: () => {}, onDepthChanged: () => {} },
      { fetchFreshWalls: wallFetch, subscribeFeed: () => () => {}, now: () => (T0 + 300) as UnixSeconds },
    );
    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "D" });
    controller.setTarget({ symbol: "IDX:KOSPI" as never, venue: "combined" as ShownVenue, period: "1m" });
    expect(wallFetch).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("forwards freshWall display mode changes to the attached FreshWallOverlay on syncFeeds", async () => {
    const bars = [bar(0), bar(1), bar(2)];
    let wallConfig: IndicatorConfig = {
      id: "walls",
      spec: { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
      panel: "price",
      visible: true,
      style: { colors: ["down", "up"], width: 1 },
    };
    const wallFetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => ({
      symbol: "005930",
      date,
      source: "store",
      windowMs: 600_000,
      walls: [
        {
          wall: {
            id: 1,
            side: "ask",
            lowWon: 18_370,
            highWon: 18_390,
            bornMs: (T0 + 10) * 1000,
            addedFromMs: (T0 + 10) * 1000,
            addedToMs: (T0 + 10) * 1000,
            qty: 7_000,
            peakQty: 7_000,
            levelMedianQty: 500,
          },
          endedMs: (T0 + 130) * 1000,
          points: [],
        },
      ],
    }));

    let overlay: FreshWallOverlay | null = null;
    const coordByChartTime = new Map<number, number>(bars.map((b, i) => [toChartTime(b.t), 100 + i * 20]));
    const chart = {
      timeScale: () => ({
        getVisibleLogicalRange: () => ({ from: 0, to: 2 }),
        options: () => ({ barSpacing: 20 }),
        timeToCoordinate: (time: Time) => coordByChartTime.get(Number(time)) ?? null,
      }),
    } as unknown as IChartApi;
    const series = {
      attachPrimitive: vi.fn((primitive: ISeriesPrimitive<Time>) => {
        if (primitive instanceof FreshWallOverlay) {
          overlay = primitive;
          primitive.attached({ chart, series, requestUpdate: () => {}, horzScaleBehavior: {} as never });
        }
      }),
      detachPrimitive: vi.fn(),
      priceToCoordinate: (price: number) => (price === 18_390 ? 50 : price === 18_370 ? 80 : null),
    } as unknown as ISeriesApi<SeriesType, Time>;

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [wallConfig],
        onTotalsChanged: () => {},
        onDepthChanged: () => {},
      },
      { fetchFreshWalls: wallFetch, subscribeFeed: () => () => {}, now: () => (T0 + 300) as UnixSeconds },
    );
    controller.attachMainSeries(series);
    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    await vi.waitFor(() => expect(controller.freshWallState(wallConfig)).toBe("ready"));

    const drawCurrent = () => {
      const fillRect = vi.fn();
      const strokeRect = vi.fn();
      const stroke = vi.fn();
      const fillText = vi.fn();
      const context = {
        save: vi.fn(),
        restore: vi.fn(),
        fillRect,
        strokeRect,
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke,
        fillText,
        measureText: vi.fn(() => ({ width: 20 })),
        font: "",
        textBaseline: "",
        fillStyle: "",
        strokeStyle: "",
        globalAlpha: 1,
        lineWidth: 1,
      };
      overlay!.paneViews()[0]!.renderer()!.draw({
        useBitmapCoordinateSpace: (cb: (scope: { context: unknown; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) =>
          cb({ context, horizontalPixelRatio: 1, verticalPixelRatio: 1 }),
      } as never);
      return { fillRect, strokeRect, stroke, fillText };
    };

    const numberMode = drawCurrent();
    expect(numberMode.fillRect).not.toHaveBeenCalled();
    expect(numberMode.strokeRect).not.toHaveBeenCalled();
    expect(numberMode.stroke).not.toHaveBeenCalled();
    expect(numberMode.fillText).toHaveBeenCalledTimes(1);

    wallConfig = { ...wallConfig, spec: { kind: "freshWall", display: "line", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 } };
    controller.syncFeeds();
    const lineMode = drawCurrent();
    expect(lineMode.fillRect).toHaveBeenCalledTimes(1);
    expect(lineMode.strokeRect).toHaveBeenCalledTimes(1);
    expect(lineMode.stroke).toHaveBeenCalledTimes(1);
    expect(lineMode.fillText).not.toHaveBeenCalled();

    wallConfig = { ...wallConfig, spec: { kind: "freshWall", display: "both", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 } };
    controller.syncFeeds();
    const bothMode = drawCurrent();
    expect(bothMode.fillRect).toHaveBeenCalledTimes(1);
    expect(bothMode.strokeRect).toHaveBeenCalledTimes(1);
    expect(bothMode.stroke).toHaveBeenCalledTimes(1);
    expect(bothMode.fillText).toHaveBeenCalledTimes(1);

    controller.dispose();
  });

  it("formats quoteTotals legend rows for shares, won, density, and turnover", () => {
    const bars: Bar[] = [
      { t: T0 as UnixSeconds, o: 100_000, h: 100_000, l: 100_000, c: 100_000, v: 20_000 },
    ];
    const controller = new QuoteIndicatorController({
      bars: () => bars,
      tokens: () => TOKENS,
      configs: () => [TOTALS_CONFIG],
      period: () => "1m",
      onTotalsChanged: () => {},
      onDepthChanged: () => {},
    });
    const pt = {
      t: T0 as UnixSeconds,
      ask: 61_287,
      bid: 110_859,
      askWon: 6_128_700_000,
      bidWon: 11_085_900_000,
      askBandWon: 5_000_000_000,
      bidBandWon: 10_000_000_000,
      askSpanPpm: 5_000,
      bidSpanPpm: 5_000,
    };
    controller.setTotalsOverride({ state: "ready", at: (t) => (t === T0 ? pt : undefined) });

    const sharesRow = controller.totalsRow({ ...TOTALS_CONFIG, spec: { kind: "quoteTotals", unit: "shares" } }, T0 as UnixSeconds, TOKENS, null);
    expect(sharesRow.name).toBe("총잔량");
    expect(sharesRow.values.map((v) => v.text)).toEqual(["6만", "11만"]);

    const wonRow = controller.totalsRow({ ...TOTALS_CONFIG, spec: { kind: "quoteTotals", unit: "won" } }, T0 as UnixSeconds, TOKENS, null);
    expect(wonRow.name).toBe("총잔량 금액");
    expect(wonRow.values.map((v) => v.text)).toEqual(["61.29억", "111억"]);

    const densityRow = controller.totalsRow({ ...TOTALS_CONFIG, spec: { kind: "quoteTotals", unit: "density" } }, T0 as UnixSeconds, TOKENS, null);
    expect(densityRow.name).toBe("총잔량 밀도");
    expect(densityRow.values.map((v) => v.text)).toEqual(["100억/1%", "200억/1%"]);

    const turnoverRow = controller.totalsRow({ ...TOTALS_CONFIG, spec: { kind: "quoteTotals", unit: "turnover" } }, T0 as UnixSeconds, TOKENS, null);
    expect(turnoverRow.name).toBe("총잔량 소화 시간");
    expect(turnoverRow.values.map((v) => v.text)).toEqual(["5.0분/1%", "10.0분/1%"]);

    controller.dispose();
  });
});
