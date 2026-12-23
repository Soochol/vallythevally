import { describe, expect, it } from "vitest";
import { buildRoundTrips, generateDemoTrades, matchesMatrixCell, parseMatrixCellKey } from "./journalEngine";
import type { JournalTrade, StoredDayExecutions } from "./journalTypes";
import {
  buildMatrixModel,
  buildMirrorModel,
  buildQuadModel,
  buildRibbonModel,
  buildScatterModel,
  buildStripModel,
  STRIP_MARKER_ROW_HEIGHT,
} from "./journalWhereChartModels";
import {
  aggregateWhere,
  breakevenRatio,
  buildHoldConclusion,
  buildStyleConclusion,
  buildTimeConclusion,
  buildUniformSessionScale,
  layoutBeeswarm,
  resolveDefaultStyleTab,
  STYLE_QUAD_MIN_TRADES,
  WHERE_SESSIONS,
  WHERE_STYLES,
} from "./journalWhereModel";

function makeTrades(): readonly JournalTrade[] {
  const history: StoredDayExecutions[] = [
    {
      day: "2026-11-25",
      executions: [
        { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_500, time: "09:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        { orderNo: "B2", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 200_000, time: "11:45:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        { orderNo: "B3", code: "000660", name: "SK하이닉스", side: "buy", quantity: 10, price: 196_000, time: "12:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        { orderNo: "S2", code: "000660", name: "SK하이닉스", side: "sell", quantity: 20, price: 190_000, time: "13:50:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        { orderNo: "B4", code: "042700", name: "한미반도체", side: "buy", quantity: 10, price: 120_000, time: "15:22:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      ],
    },
    {
      day: "2026-11-27",
      executions: [
        { orderNo: "S4", code: "042700", name: "한미반도체", side: "sell", quantity: 10, price: 128_000, time: "09:15:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
      ],
    },
  ];
  return buildRoundTrips(history);
}

describe("journalWhereModel", () => {
  it("세션 축은 8개 시간대에 정확히 균등 폭을 배정한다", () => {
    const scale = buildUniformSessionScale(60, 700);
    expect(scale.bands).toHaveLength(WHERE_SESSIONS.length);
    const widths = scale.bands.map(([a, b]) => b - a);
    for (const w of widths) {
      expect(w).toBeCloseTo(80, 6);
    }
    expect(scale.xOfMinute(540, 1)).toBeCloseTo(scale.bands[1]![0], 6);
    expect(scale.xOfMinute(555, 1)).toBeCloseTo((scale.bands[1]![0] + scale.bands[1]![1]) / 2, 6);
    expect(scale.xOfMinute(925, 6)).toBeCloseTo((scale.bands[6]![0] + scale.bands[6]![1]) / 2, 6);
  });

  it("손익 리본은 진입 시각순 누적 손익과 매수·매도 체결 스트립을 계산한다", () => {
    const trades = makeTrades();
    const model = buildRibbonModel(trades, false, 700);
    expect(model.bands).toHaveLength(8);
    expect(model.bands[1]!.agg.n).toBe(1);
    expect(model.bands[1]!.agg.net).toBe(50_000);
    expect(model.bands[4]!.agg.n).toBe(1);
    expect(model.bands[4]!.agg.net).toBe(-160_000);
    expect(model.bands[6]!.agg.n).toBe(1);
    expect(model.bands[6]!.agg.net).toBe(80_000);
    expect(model.finalCum).toBe(-30_000);
    expect(model.buyTicks).toHaveLength(4);
    expect(model.sellTicks).toHaveLength(3);
    expect(model.showSparseDots).toBe(true);
    for (let i = 1; i < model.points.length; i += 1) {
      expect(model.points[i]!.x).toBeGreaterThanOrEqual(model.points[i - 1]!.x);
    }
  });

  it("진입→청산 매트릭스는 불가능 조합을 구분하고 스윙 거래를 익일+ 열에 배치한다", () => {
    const trades = makeTrades();
    const model = buildMatrixModel(trades, false, 720);
    expect(model.colLabels).toHaveLength(9);
    expect(model.colLabels[8]).toBe("익일+");

    const impossibleCell = model.cells.find((c) => c.key === "4-1")!;
    expect(impossibleCell.impossible).toBe(true);
    expect(impossibleCell.tooltip).toBeNull();

    const sameSlot = model.cells.find((c) => c.key === "1-1")!;
    expect(sameSlot.impossible).toBe(false);
    expect(sameSlot.agg.n).toBe(1);
    expect(sameSlot.agg.net).toBe(50_000);

    const lunchToAft = model.cells.find((c) => c.key === "4-5")!;
    expect(lunchToAft.agg.n).toBe(1);
    expect(lunchToAft.agg.net).toBe(-160_000);

    const swingCell = model.cells.find((c) => c.key === "6-8")!;
    expect(swingCell.impossible).toBe(false);
    expect(swingCell.agg.n).toBe(1);
    expect(swingCell.agg.net).toBe(80_000);

    expect(parseMatrixCellKey("6-8")).toEqual([6, 8]);
    expect(parseMatrixCellKey("bad")).toBeNull();
    expect(trades.filter((t) => matchesMatrixCell(t, "6-8")).map((t) => t.code)).toEqual(["042700"]);
    expect(trades.filter((t) => matchesMatrixCell(t, "4-5")).map((t) => t.code)).toEqual(["000660"]);
  });

  it("진입방식 기본 탭은 표본이 8건 미만이면 분포 스트립, 8건 이상이면 기대값 지도를 고른다", () => {
    expect(STYLE_QUAD_MIN_TRADES).toBe(8);
    expect(resolveDefaultStyleTab(0)).toBe("strip");
    expect(resolveDefaultStyleTab(2)).toBe("strip");
    expect(resolveDefaultStyleTab(7)).toBe("strip");
    expect(resolveDefaultStyleTab(8)).toBe("quad");
    expect(resolveDefaultStyleTab(45)).toBe("quad");
  });

  it("기대값 지도는 본전 손익비 공식과 손실·수익 한쪽만 있는 방식의 가장자리 고정 상태를 계산한다", () => {
    expect(breakevenRatio(50)).toBeCloseTo(1, 6);
    expect(breakevenRatio(25)).toBeCloseTo(3, 6);
    expect(breakevenRatio(75)).toBeCloseTo(1 / 3, 6);
    expect(breakevenRatio(0)).toBeNull();

    const trades = makeTrades();
    const quad = buildQuadModel(trades, false, 700);
    expect(quad.bubbles).toHaveLength(2);
    const single = quad.bubbles.find((b) => b.style.idx === 0)!;
    const averagingDown = quad.bubbles.find((b) => b.style.idx === 2)!;
    expect(single.pinned).toBe(true);
    expect(single.agg.w).toBe(2);
    expect(single.agg.l).toBe(0);
    expect(averagingDown.pinned).toBe(true);
    expect(averagingDown.agg.w).toBe(0);
    expect(averagingDown.agg.l).toBe(1);
  });

  it("비즈웜 배치는 같은 x의 점들이 겹치지 않도록 최소 거리를 보장한다", () => {
    const r = 4.5;
    const minDist = r * 2 + 1.5;
    const placed = layoutBeeswarm(
      Array.from({ length: 6 }, (_, i) => ({ x: 200, item: i })),
      r,
    );
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const dx = placed[i]!.x - placed[j]!.x;
        const dy = placed[i]!.dy - placed[j]!.dy;
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(minDist - 1e-6);
      }
    }
  });

  it("보유기간 미러 분포와 산점도는 구간별 손익·중앙값 비대칭·IQR을 계산한다", () => {
    const trades = makeTrades();
    const mirror = buildMirrorModel(trades, false, 700);
    expect(mirror.buckets[1]!.agg.gw).toBe(50_000);
    expect(mirror.buckets[3]!.agg.gl).toBe(-160_000);
    expect(mirror.buckets[4]!.agg.gw).toBe(80_000);
    expect(mirror.medianMarkers).toHaveLength(2);

    const demo = generateDemoTrades("2026-11-27");
    const scatter = buildScatterModel(demo, true, 760);
    expect(scatter.points).toHaveLength(demo.length);
    expect(scatter.buckets.some((b) => b.iqrBox !== null)).toBe(true);
    expect(scatter.buckets.some((b) => b.medianLine !== null)).toBe(true);

    const strip = buildStripModel(
      demo,
      true,
      760,
      WHERE_STYLES.map((style) => ({ key: String(style.idx), label: style.name, toneClass: null, has: (trade: JournalTrade) => trade.styleIdx === style.idx })),
      STRIP_MARKER_ROW_HEIGHT,
    );
    expect(strip.lanes).toHaveLength(3);
    expect(strip.lanes.some((l) => l.markers.length > 0)).toBe(true);
  });

  it("각 카드의 데이터 기반 결론 문장이 손익·승률 함정·보유 비대칭을 정확히 요약한다", () => {
    expect(buildTimeConclusion([], true).map((s) => s.text).join("")).toContain("청산된 거래가 없습니다");
    expect(buildStyleConclusion([], true).map((s) => s.text).join("")).toContain("청산된 거래가 없습니다");
    expect(buildHoldConclusion([], true).map((s) => s.text).join("")).toContain("청산된 거래가 없습니다");

    const trades = makeTrades();
    const timeText = buildTimeConclusion(trades, false).map((s) => s.text).join("");
    expect(timeText).toContain("동시호가(15:20–30)");
    expect(timeText).toContain("점심(11:30–13:30)");

    const styleText = buildStyleConclusion(trades, false).map((s) => s.text).join("");
    expect(styleText).toContain("단발");
    expect(styleText).toContain("물타기");

    const holdText = buildHoldConclusion(trades, false).map((s) => s.text).join("");
    expect(holdText).toContain("수익 거래는");
    expect(holdText).toContain("손실 거래는");

    const trapHistory: StoredDayExecutions[] = [
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "2", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 69_000, time: "09:12:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "3", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 70_000, time: "09:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "4", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "10:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "5", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 69_000, time: "10:12:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "6", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 70_000, time: "10:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "7", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "11:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "8", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 68_000, time: "11:12:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "9", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 64_000, time: "13:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ];
    const trapTrades = buildRoundTrips(trapHistory);
    const trapAgg = aggregateWhere(trapTrades, false);
    expect(trapAgg.wr).toBeCloseTo(66.67, 1);
    expect(trapAgg.net).toBeLessThan(0);
    const trapText = buildStyleConclusion(trapTrades, false).map((s) => s.text).join("");
    expect(trapText).toContain("물타기는 승률이");
    expect(trapText).toContain("총손익은");
  });
});
