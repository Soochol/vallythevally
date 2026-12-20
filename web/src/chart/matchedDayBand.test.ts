import type { Coordinate, IChartApiBase, IPrimitivePaneRenderer, ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { KstDate } from "../api/generated/KstDate";
import { toChartTime } from "../lib/time";
import { RIGHT_OFFSET } from "./initialRange";
import {
  findMatchedBarIndex,
  MATCHED_DAY_FOLLOW_BARS,
  MatchedDayBandPrimitive,
  matchedDayBandWidth,
  MIN_BAND_WIDTH_PX,
  positionMatchedDayRange,
  type BandTimeScale,
} from "./matchedDayBand";

const kstSec = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

const barOn = (date: KstDate): Bar => ({
  t: kstSec(`${date}T00:00:00`),
  o: 70_000,
  h: 71_000,
  l: 69_000,
  c: 70_500,
  v: 1000,
});

function tradingDays(count: number, startIso = "2026-10-01"): Bar[] {
  const out: Bar[] = [];
  const cursor = new Date(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const y = String(cursor.getUTCFullYear()).padStart(4, "0");
      const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
      const d = String(cursor.getUTCDate()).padStart(2, "0");
      out.push(barOn(`${y}-${m}-${d}`));
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

describe("findMatchedBarIndex", () => {
  test("일봉에서 정확히 일치하는 날짜와 빠진 거래일의 직전 봉, 상장 전 날짜를 구분한다", () => {
    const bars = [barOn("2026-11-16"), barOn("2026-11-17"), barOn("2026-11-19"), barOn("2026-11-20")];
    expect(findMatchedBarIndex(bars, "2026-11-17", "D")).toBe(1);
    expect(findMatchedBarIndex(bars, "2026-11-18", "D")).toBe(1);
    expect(findMatchedBarIndex(bars, "2026-11-10", "D")).toBe(-1);
    expect(findMatchedBarIndex(bars, "2026-11-25", "D")).toBe(3);
  });

  test("주봉·월봉에서는 매칭일이 속한 구간 봉을 찾고 분봉에서는 -1을 반환한다", () => {
    const weekly = [barOn("2026-11-09"), barOn("2026-11-16"), barOn("2026-11-23")];
    expect(findMatchedBarIndex(weekly, "2026-11-18", "W")).toBe(1);
    const monthly = [barOn("2026-10-01"), barOn("2026-11-01"), barOn("2026-12-01")];
    expect(findMatchedBarIndex(monthly, "2026-11-18", "M")).toBe(1);
    expect(findMatchedBarIndex(weekly, "2026-11-18", "5m")).toBe(-1);
  });
});

describe("positionMatchedDayRange", () => {
  test("현재 봉 폭을 유지하면서 매칭일 + 10거래일 봉 뒤에 rightOffset 여백을 둔다", () => {
    const bars = tradingDays(30);
    const matchDate = new Date(toChartTime(bars[10]!.t) * 1000).toISOString().slice(0, 10);
    const range = positionMatchedDayRange({
      bars,
      matchedDay: matchDate,
      period: "D",
      currentRange: { from: 12, to: 27 },
      fallbackSpan: 130,
      rightOffset: RIGHT_OFFSET,
      timeToIndex: (time) => bars.findIndex((b) => toChartTime(b.t) === time),
    });
    const endLogical = 10 + MATCHED_DAY_FOLLOW_BARS;
    expect(range).toEqual({ from: endLogical + RIGHT_OFFSET - 15, to: endLogical + RIGHT_OFFSET });
    expect(range!.to - range!.from).toBe(15);
  });

  test("매칭일 뒤에 10거래일이 모자라면 최신 봉 뒤에 rightOffset 여백을 두고 봉 폭은 그대로 둔다", () => {
    const bars = tradingDays(30);
    const matchDate = new Date(toChartTime(bars[25]!.t) * 1000).toISOString().slice(0, 10);
    const range = positionMatchedDayRange({
      bars,
      matchedDay: matchDate,
      period: "D",
      currentRange: { from: 5, to: 23 },
      fallbackSpan: 130,
      rightOffset: RIGHT_OFFSET,
      timeToIndex: (time) => bars.findIndex((b) => toChartTime(b.t) === time),
    });
    expect(range).toEqual({ from: 29 + RIGHT_OFFSET - 18, to: 29 + RIGHT_OFFSET });
    expect(range!.to - range!.from).toBe(18);
  });

  test("일목균형표 등으로 rightOffset이 커져도 오른쪽 끝을 정확히 그만큼 밀고 봉 폭을 유지한다", () => {
    const bars = tradingDays(30);
    const matchDate = new Date(toChartTime(bars[10]!.t) * 1000).toISOString().slice(0, 10);
    const ichimokuOffset = 30;
    const range = positionMatchedDayRange({
      bars,
      matchedDay: matchDate,
      period: "D",
      currentRange: { from: 4, to: 20 },
      fallbackSpan: 130,
      rightOffset: ichimokuOffset,
      timeToIndex: (time) => bars.findIndex((b) => toChartTime(b.t) === time),
    });
    const endLogical = 10 + MATCHED_DAY_FOLLOW_BARS;
    expect(range).toEqual({ from: endLogical + ichimokuOffset - 16, to: endLogical + ichimokuOffset });
    expect(range!.to - range!.from).toBe(16);
  });

  test("rightOffset이 0이거나 음수·비유한 값이면 여백 0으로 보정하고 봉 폭을 유지한다", () => {
    const bars = tradingDays(30);
    const matchDate = new Date(toChartTime(bars[10]!.t) * 1000).toISOString().slice(0, 10);
    const endLogical = 10 + MATCHED_DAY_FOLLOW_BARS;
    for (const badOffset of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const range = positionMatchedDayRange({
        bars,
        matchedDay: matchDate,
        period: "D",
        currentRange: { from: 12, to: 27 },
        fallbackSpan: 130,
        rightOffset: badOffset,
        timeToIndex: (time) => bars.findIndex((b) => toChartTime(b.t) === time),
      });
      expect(range).toEqual({ from: endLogical - 15, to: endLogical });
      expect(range!.to - range!.from).toBe(15);
    }
  });

  test("현재 범위가 없으면 fallbackSpan을 쓰고 logical offset과 상장 전 날짜를 처리한다", () => {
    const bars = tradingDays(20);
    const matchDate = new Date(toChartTime(bars[5]!.t) * 1000).toISOString().slice(0, 10);
    const offset = 4;
    const range = positionMatchedDayRange({
      bars,
      matchedDay: matchDate,
      period: "D",
      currentRange: null,
      fallbackSpan: 90,
      rightOffset: RIGHT_OFFSET,
      timeToIndex: (time) => {
        const idx = bars.findIndex((b) => toChartTime(b.t) === time);
        return idx >= 0 ? idx + offset : null;
      },
    });
    expect(range).toEqual({ from: 15 + offset + RIGHT_OFFSET - 90, to: 15 + offset + RIGHT_OFFSET });

    expect(positionMatchedDayRange({
      bars,
      matchedDay: "2020-01-02",
      period: "D",
      currentRange: { from: 0, to: 10 },
      fallbackSpan: 90,
      rightOffset: RIGHT_OFFSET,
      timeToIndex: (time) => bars.findIndex((b) => toChartTime(b.t) === time),
    })).toBeNull();
  });
});

describe("MatchedDayBandPrimitive", () => {
  function makeScale(bars: readonly Bar[], spacing: number, width = 600, offsetX = 100): BandTimeScale {
    return {
      width: () => width,
      options: () => ({ barSpacing: spacing } as ReturnType<BandTimeScale["options"]>),
      timeToCoordinate: (time) => {
        const idx = bars.findIndex((b) => toChartTime(b.t) === time);
        return idx >= 0 ? ((offsetX + idx * spacing) as Coordinate) : null;
      },
    };
  }

  test("이웃 봉 간격이나 최소 3px 하한으로 단일 봉 배경 띠와 시간축 날짜 라벨을 그린다", () => {
    const bars = [barOn("2026-11-16"), barOn("2026-11-17"), barOn("2026-11-18"), barOn("2026-11-19")];
    const scale = makeScale(bars, 10, 600, 100);
    const requestUpdate = vi.fn();
    const primitive = new MatchedDayBandPrimitive(
      { bars: () => bars, period: () => "D", timeScale: () => scale },
      { dayBand: "rgba(255, 255, 255, 0.07)", onData: "#080A0D", accent: "#ECEEF1" },
    );
    primitive.attached({
      chart: { timeScale: () => scale } as unknown as IChartApiBase<Time>,
      series: {} as ISeriesApi<SeriesType, Time>,
      requestUpdate,
    } as unknown as SeriesAttachedParameter<Time>);

    expect(primitive.paneViews()).toHaveLength(1);
    expect(primitive.paneViews()[0]!.zOrder?.()).toBe("bottom");
    expect(primitive.timeAxisViews()).toEqual([]);

    primitive.setMatchedDay("2026-11-18");
    expect(requestUpdate).toHaveBeenCalledTimes(1);

    const axisViews = primitive.timeAxisViews();
    expect(axisViews).toHaveLength(1);
    expect(axisViews[0]!.coordinate()).toBe(120);
    expect(axisViews[0]!.text()).toBe("2026-11-18");
    expect(axisViews[0]!.textColor()).toBe("#080A0D");
    expect(axisViews[0]!.backColor()).toBe("#ECEEF1");
    expect(axisViews[0]!.visible?.()).toBe(true);

    const fillRect = vi.fn();
    const context = { save: vi.fn(), restore: vi.fn(), fillStyle: "", fillRect } as unknown as CanvasRenderingContext2D;
    const target = {
      useBitmapCoordinateSpace: (fn: (scope: {
        context: CanvasRenderingContext2D;
        bitmapSize: { width: number; height: number };
        mediaSize: { width: number; height: number };
        horizontalPixelRatio: number;
        verticalPixelRatio: number;
      }) => void) => fn({
        context,
        bitmapSize: { width: 1200, height: 800 },
        mediaSize: { width: 600, height: 400 },
        horizontalPixelRatio: 2,
        verticalPixelRatio: 2,
      }),
      useMediaCoordinateSpace: vi.fn(),
    } as unknown as Parameters<IPrimitivePaneRenderer["draw"]>[0];
    primitive.paneViews()[0]!.renderer()!.draw(target);
    expect(context.fillStyle).toBe("rgba(255, 255, 255, 0.07)");
    expect(fillRect).toHaveBeenCalledWith(230, 0, 20, 800);

    primitive.setTheme({ dayBand: "rgba(22, 24, 28, 0.07)", onData: "#F7F9FC", accent: "#16181C" });
    expect(requestUpdate).toHaveBeenCalledTimes(2);
    expect(primitive.timeAxisViews()[0]!.textColor()).toBe("#F7F9FC");
    expect(primitive.timeAxisViews()[0]!.backColor()).toBe("#16181C");

    primitive.setMatchedDay(null);
    expect(requestUpdate).toHaveBeenCalledTimes(3);
    expect(primitive.timeAxisViews()).toEqual([]);
  });

  test("극단적으로 좁은 봉 간격은 3px 이상으로 보정하고 화면 밖 좌표에서는 시간축 라벨을 숨긴다", () => {
    const bars = [barOn("2026-11-16"), barOn("2026-11-17")];
    const tightScale = makeScale(bars, 1.2, 200, 250);
    expect(matchedDayBandWidth(bars, 1, 251.2, tightScale)).toBe(MIN_BAND_WIDTH_PX);

    const primitive = new MatchedDayBandPrimitive(
      { bars: () => bars, period: () => "D", timeScale: () => tightScale },
      { dayBand: "rgba(255, 255, 255, 0.07)", onData: "#080A0D", accent: "#ECEEF1" },
    );
    primitive.setMatchedDay("2026-11-17");
    expect(primitive.timeAxisViews()[0]!.visible?.()).toBe(false);
  });
});
