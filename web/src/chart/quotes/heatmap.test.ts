import type { IChartApi, ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ThemeTokens } from "../theme";
import { QuoteDepthHeatmap, type QuoteDepthLayer } from "./heatmap";

const TOKENS = { up: "#FF6B78", down: "#5B9BFF" } as unknown as ThemeTokens;

describe("QuoteDepthHeatmap", () => {
  it("maps layer zOrder from aboveBars and draws depth cells for visible bars", () => {
    const t0 = Date.parse("2026-11-25T09:00:00+09:00") / 1000 as UnixSeconds;
    const layers: QuoteDepthLayer[] = [
      {
        spec: { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false },
        style: { colors: ["down", "up"], width: 1 },
        view: {
          state: "ready",
          at: (t) => (t === t0 ? { t: t0, asks: [[70_100, 1_000]], bids: [[70_000, 2_000]] } : undefined),
        },
      },
      {
        spec: { kind: "quoteDepth", source: "close", topLevels: 1, maxOpacity: 0.5, aboveBars: true },
        style: { colors: ["down", "up"], width: 1 },
        view: { state: "ready", at: () => undefined },
      },
    ];
    const requestUpdate = vi.fn();
    const heatmap = new QuoteDepthHeatmap({
      bars: () => [{ t: t0 }],
      tokens: () => TOKENS,
      layers: () => layers,
    });
    const chart = {
      timeScale: () => ({
        getVisibleLogicalRange: () => ({ from: 0, to: 0 }),
        options: () => ({ barSpacing: 10 }),
        timeToCoordinate: () => 50,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 1000 - price,
    } as unknown as ISeriesApi<SeriesType, Time>;

    heatmap.attached({ chart, series, requestUpdate } as unknown as SeriesAttachedParameter<Time>);
    expect(heatmap.paneViews().map((v) => v.zOrder?.())).toEqual(["bottom", "normal"]);

    const fillRect = vi.fn();
    const context = { fillStyle: "", fillRect } as unknown as CanvasRenderingContext2D;
    heatmap.paneViews()[0]!.renderer()!.draw({
      useBitmapCoordinateSpace: (cb: (scope: { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) =>
        cb({ context, horizontalPixelRatio: 1, verticalPixelRatio: 1 }),
    } as never);

    expect(fillRect).toHaveBeenCalledTimes(2);
    heatmap.redraw();
    expect(requestUpdate).toHaveBeenCalledTimes(1);
    heatmap.detached();
    expect(heatmap.paneViews()).toEqual([]);
  });
});
