import type { IChartApi, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FreshWall } from "../../api/generated/FreshWall";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteTotalsPage } from "../../api/generated/QuoteTotalsPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { FeedRequest } from "../../feed/marketSocket";
import type { ScreenFeedEvent } from "../../feed/lossGate";
import type { ShownVenue } from "../../lib/venue";
import { FreshWallOverlay } from "../quotes/freshWalls";
import type { IndicatorConfig } from "../settings";
import type { ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";
import { freshWallStateMessage, QuoteIndicatorController, quoteStateMessage } from "./quoteFamily";

const TOKENS = { text2: "text2", up: "#FF6B78", down: "#5B9BFF" } as unknown as ThemeTokens;
const T0 = Date.parse("2026-11-25T09:00:00+09:00") / 1000;
const bar = (minute: number): Bar => ({ t: (T0 + minute * 60) as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 });

const TOTALS_CONFIG: IndicatorConfig = {
  id: "totals",
  spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true },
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
    expect(quoteStateMessage("disabled")).toBe("자료 폴더 미설정");
    expect(quoteStateMessage("notCollected")).toBe("자료를 받지 않는 종목");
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

  it("formats quoteDepth legend rows with thickest ask and bid levels without subscribing to micro feeds", async () => {
    const depthFetch = vi.fn(async (): Promise<QuoteDepthPage> => ({
      available: true,
      venue: "combined",
      source: "priceMax",
      days: [{ date: "2026-11-25", state: "closed" }],
      points: [{ t: T0 as UnixSeconds, asks: [[70_100, 1_000], [70_200, 2_500]], bids: [[70_000, 3_000]] }],
    }));
    const subscribeFeed = vi.fn(() => vi.fn());
    const bars = [bar(0), bar(1)];

    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [DEPTH_CONFIG],
        onTotalsChanged: () => {},
        onDepthChanged: () => {},
      },
      { fetchQuoteDepth: depthFetch, subscribeFeed, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(subscribeFeed).toHaveBeenCalledTimes(0);

    await vi.waitFor(() => {
      const row = controller.depthRow(DEPTH_CONFIG, T0 as UnixSeconds, TOKENS);
      expect(row.values.map((v) => v.text)).toEqual(["70,200 2,500", "70,000 3,000"]);
    });

    controller.dispose();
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
    let feedHandler: ((m: ScreenFeedEvent) => void) | null = null;
    const unsub = vi.fn();
    const subscribeFeed = vi.fn((_req: FeedRequest, handler: (m: ScreenFeedEvent) => void) => {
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

    feedHandler!({ type: "resync", at: 0, missed: false, cause: "socket_close" });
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
    expect(controller.freshWallRow(wallConfig, bar(0).t, TOKENS).values[0]!.text).toBe("자료 없음");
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

  it("shows ask minus bid and the quoteRatio reading in the quoteTotals legend row", () => {
    const controller = new QuoteIndicatorController({
      bars: () => [bar(0)],
      tokens: () => TOKENS,
      configs: () => [TOTALS_CONFIG],
      period: () => "1m",
      onTotalsChanged: () => {},
      onDepthChanged: () => {},
    });
    const ratioConfig: IndicatorConfig = { ...TOTALS_CONFIG, id: "ratio", spec: { kind: "quoteRatio", view: "area" }, style: { colors: ["down", "up"], width: 2 } };
    const valuesOf = (ask: number, bid: number, spec: IndicatorConfig["spec"]) => {
      controller.setTotalsOverride({
        state: "ready",
        at: () => ({ t: T0 as UnixSeconds, ask, bid, askWon: ask * 100_000, bidWon: bid * 100_000, askBandWon: 0, bidBandWon: 0, askSpanPpm: 0, bidSpanPpm: 0 }),
      });
      return {
        totals: controller.totalsRow({ ...TOTALS_CONFIG, spec }, T0 as UnixSeconds, TOKENS, null),
        ratio: controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null).values,
      };
    };

    for (const [ask, bid, net, reading] of [
      [61_287, 110_859, { text: "−5만", color: TOKENS.up }, { text: "0.55배", color: TOKENS.up }],
      [110_859, 61_287, { text: "+5만", color: TOKENS.down }, { text: "1.81배", color: TOKENS.down }],
      [60_000, 0, { text: "+6만", color: TOKENS.down }, { text: "매수 잔량 없음", color: TOKENS.text2 }],
      [0, 60_000, { text: "−6만", color: TOKENS.up }, { text: "매도 잔량 없음", color: TOKENS.text2 }],
    ] as const) {
      const { totals, ratio } = valuesOf(ask, bid, { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
      expect(ratio).toEqual([reading]);
      expect(totals.values).toEqual([net, { text: "호가비", color: TOKENS.text2 }, ...ratio]);
    }

    expect(valuesOf(0, 0, { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true }).totals.values).toEqual([{ text: "0", color: TOKENS.text2 }]);
    expect(valuesOf(61_287, 110_859, { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: false }).totals.values.map((v) => v.text)).toEqual(["−5만"]);

    const split = { kind: "quoteTotals", view: "split", showAsk: true, showBid: true, unit: "shares", showRatio: true } as const;
    expect(valuesOf(61_287, 110_859, split).totals.values).toEqual([
      { text: "매도", color: TOKENS.text2 },
      { text: "6만", color: TOKENS.down },
      { text: "매수", color: TOKENS.text2 },
      { text: "11만", color: TOKENS.up },
    ]);
    expect(valuesOf(61_287, 110_859, { ...split, showAsk: false }).totals.values.map((v) => v.text)).toEqual(["매수", "11만"]);

    const won = valuesOf(61_287, 110_859, { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true }).totals;
    expect(won.name).toBe("총잔량 금액");
    expect(won.values.map((v) => v.text)).toEqual(["−49.6억", "호가비", "0.55배"]);

    controller.dispose();
  });

  it("opens totalsFeed for quoteRatio alone and formats ratioRow for values, zero sides, empty, statuses, and custom colors", () => {
    const ratioConfig: IndicatorConfig = {
      id: "ratio",
      spec: { kind: "quoteRatio", view: "area" },
      panel: "quotes",
      visible: true,
      style: { colors: ["down", "up"], width: 2 },
    };
    const totalsFetch = vi.fn(async (): Promise<QuoteTotalsPage> => ({ status: "ok", points: [], gaps: [] } as never));
    const bars = [bar(0), bar(1)];
    const controller = new QuoteIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [ratioConfig],
        period: () => "1m",
        onTotalsChanged: () => {},
        onDepthChanged: () => {},
      },
      { fetchQuoteTotals: totalsFetch, now: () => (T0 + 300) as UnixSeconds },
    );

    controller.setTarget({ symbol: "005930", venue: "combined" as ShownVenue, period: "1m" });
    expect(totalsFetch).toHaveBeenCalledTimes(1);

    controller.setTotalsOverride({ state: "loading", at: () => undefined });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null).state).toBe("pending");
    expect(controller.ratioRow({ ...ratioConfig, visible: false }, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      state: "hidden",
      values: [],
      color: TOKENS.down,
    });

    for (const [state, text] of [
      ["disabled", "자료 폴더 미설정"],
      ["notCollected", "자료를 받지 않는 종목"],
      ["failed", "호가 자료 조회 실패"],
    ] as const) {
      controller.setTotalsOverride({ state, at: () => undefined });
      expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
        state: "ok",
        values: [{ text, color: TOKENS.text2 }],
      });
    }

    const pt = (ask: number, bid: number) => ({
      t: T0 as UnixSeconds,
      ask,
      bid,
      askWon: ask * 1000,
      bidWon: bid * 1000,
      askBandWon: ask * 500,
      bidBandWon: bid * 500,
      askSpanPpm: 5000,
      bidSpanPpm: 5000,
    });

    controller.setTotalsOverride({ state: "ready", at: () => pt(134, 100) });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      name: "호가비",
      state: "ok",
      color: TOKENS.down,
      values: [{ text: "1.34배", color: TOKENS.down }],
    });

    controller.setTotalsOverride({ state: "ready", at: () => pt(100, 200) });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      color: TOKENS.up,
      values: [{ text: "0.50배", color: TOKENS.up }],
    });

    controller.setTotalsOverride({ state: "ready", at: () => pt(100, 0) });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      color: TOKENS.down,
      values: [{ text: "매수 잔량 없음", color: TOKENS.text2 }],
    });

    controller.setTotalsOverride({ state: "ready", at: () => pt(0, 100) });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      color: TOKENS.up,
      values: [{ text: "매도 잔량 없음", color: TOKENS.text2 }],
    });

    controller.setTotalsOverride({ state: "ready", at: () => pt(0, 0) });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      color: TOKENS.down,
      values: [],
    });

    controller.setTotalsOverride({ state: "ready", at: () => undefined });
    expect(controller.ratioRow(ratioConfig, T0 as UnixSeconds, TOKENS, null)).toMatchObject({
      color: TOKENS.down,
      values: [],
    });

    const customTokens = { ...TOKENS, ind: { "ind-1": "#E3BE76", "ind-2": "#B9A6FF" } } as unknown as ThemeTokens;
    const customConfig: IndicatorConfig = { ...ratioConfig, style: { colors: ["ind-1", "ind-2"], width: 3 } };
    controller.setTotalsOverride({ state: "ready", at: () => pt(150, 100) });
    expect(controller.ratioRow(customConfig, T0 as UnixSeconds, customTokens, null)).toMatchObject({
      color: "#E3BE76",
      values: [{ text: "1.50배", color: "#E3BE76" }],
    });
    controller.setTotalsOverride({ state: "ready", at: () => pt(50, 100) });
    expect(controller.ratioRow(customConfig, T0 as UnixSeconds, customTokens, null)).toMatchObject({
      color: "#B9A6FF",
      values: [{ text: "0.50배", color: "#B9A6FF" }],
    });

    controller.dispose();
  });

  it("shows hover-date empty/failed status, single-venue combined notice, redraws on setActive(true), and projects tick replay cursor", async () => {
    const day1Bar = bar(0);
    const day2T0 = Date.parse("2026-11-26T09:00:00+09:00") / 1000;
    const day2Bar: Bar = { t: day2T0 as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 };
    const day3T0 = Date.parse("2026-11-27T09:00:00+09:00") / 1000;
    const day3Bar: Bar = { t: day3T0 as UnixSeconds, o: 100, h: 110, l: 90, c: 105, v: 1000 };
    const bars = [day1Bar, bar(1), bar(2), day2Bar, day3Bar];
    const wallConfig: IndicatorConfig = {
      id: "walls",
      spec: { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
      panel: "price",
      visible: true,
      style: { colors: ["down", "up"], width: 1 },
    };
    const wallFetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => {
      if (date === "20261126") return { symbol: "005930", date, source: "none", windowMs: 600_000, walls: [] };
      if (date === "20261127") throw new Error("boom");
      return {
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
              addedFromMs: (T0 + 5) * 1000,
              addedToMs: (T0 + 8) * 1000,
              qty: 0,
              peakQty: 9_500,
              levelMedianQty: 500,
            },
            endedMs: (T0 + 130) * 1000,
            points: [
              { recvMs: (T0 + 10) * 1000, qty: 5_000 },
              { recvMs: (T0 + 80) * 1000, qty: 9_500 },
              { recvMs: (T0 + 130) * 1000, qty: 0 },
            ],
          },
        ],
      };
    });

    const requestUpdate = vi.fn();
    const chart = {
      timeScale: () => ({
        getVisibleLogicalRange: () => ({ from: 0, to: 4 }),
        options: () => ({ barSpacing: 20 }),
        timeToCoordinate: () => 100,
      }),
    } as unknown as IChartApi;
    const series = {
      attachPrimitive: vi.fn((primitive: ISeriesPrimitive<Time>) => {
        if (primitive instanceof FreshWallOverlay) {
          primitive.attached({ chart, series, requestUpdate, horzScaleBehavior: {} as never });
        }
      }),
      detachPrimitive: vi.fn(),
      priceToCoordinate: () => 50,
    } as unknown as ISeriesApi<SeriesType, Time>;

    const controller = new QuoteIndicatorController(
      { bars: () => bars, tokens: () => TOKENS, configs: () => [wallConfig], onTotalsChanged: () => {}, onDepthChanged: () => {} },
      { fetchFreshWalls: wallFetch, subscribeFeed: () => () => {}, now: () => (day3T0 + 300) as UnixSeconds },
    );
    controller.attachMainSeries(series);
    controller.setTarget({ symbol: "005930", venue: "krx" as ShownVenue, period: "1m" });

    await vi.waitFor(() => {
      expect(controller.freshWallRow(wallConfig, day1Bar.t, TOKENS).values[0]!.text).toContain("+9,500");
      expect(controller.freshWallRow(wallConfig, day2Bar.t, TOKENS).values[0]!.text).toBe("자료 없음");
      expect(controller.freshWallRow(wallConfig, day3Bar.t, TOKENS).values[0]!.text).toBe("호가 벽 조회 실패");
    });

    const krxRow = controller.freshWallRow(wallConfig, day1Bar.t, TOKENS);
    expect(krxRow.values.some((v) => v.text === "통합호가 기준")).toBe(true);

    requestUpdate.mockClear();
    controller.setActive(false);
    controller.setActive(true);
    expect(requestUpdate).toHaveBeenCalledTimes(1);

    controller.setReplayCursor((T0 + 5) * 1000);
    expect(controller.freshWallRow(wallConfig, day1Bar.t, TOKENS).values[0]!.text).toBe("—");

    controller.setReplayCursor((T0 + 30) * 1000);
    expect(controller.freshWallRow(wallConfig, day1Bar.t, TOKENS).values[0]!.text).toContain("+5,000");

    controller.setReplayCursor((T0 + 90) * 1000);
    expect(controller.freshWallRow(wallConfig, bar(1).t, TOKENS).values[0]!.text).toContain("+9,500");

    controller.setReplayCursor(null);
    expect(controller.freshWallRow(wallConfig, day1Bar.t, TOKENS).values[0]!.text).toContain("+9,500");
    controller.dispose();
  });
});
