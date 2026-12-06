import { describe, expect, it } from "vitest";
import {
  type ClusterScreenPoint,
  JOURNAL_MARKER_HIT_RADIUS_PX,
  pickBarFillClustersAtPoint,
} from "../journal-page/JournalCandleChart";
import type { BarFillCluster } from "../journal-page/journalChartOverlay";
import type { JournalBar, JournalFill } from "../journal-page/journalTypes";
import { buildPickedFillsSheet, isSameJournalFill } from "./meJournalChartModel";

const BUY_1: JournalFill = {
  side: "buy",
  day: "2026-11-27",
  minutes: 611,
  timeLabel: "10:11:42",
  price: 212_500,
  qty: 40,
  orderNo: "B1",
  fillAt: null,
};

const BUY_2: JournalFill = {
  side: "buy",
  day: "2026-11-27",
  minutes: 613,
  timeLabel: "10:13:05",
  price: 212_200,
  qty: 20,
  orderNo: "B2",
  fillAt: null,
};

const SELL_1: JournalFill = {
  side: "sell",
  day: "2026-11-27",
  minutes: 614,
  timeLabel: "10:14:20",
  price: 214_000,
  qty: 60,
  orderNo: "S1",
  fillAt: null,
};

const BUY_CLUSTER: BarFillCluster = {
  barIdx: 10,
  side: "buy",
  count: 2,
  totalQty: 60,
  vwap: 212_400,
  fills: [BUY_1, BUY_2],
};

const SELL_CLUSTER_SAME_BAR: BarFillCluster = {
  barIdx: 10,
  side: "sell",
  count: 1,
  totalQty: 60,
  vwap: 214_000,
  fills: [SELL_1],
};

const BAR_10: JournalBar = {
  t: 1_795_741_800,
  o: 212_000,
  h: 214_500,
  l: 211_800,
  c: 213_800,
  v: 120_000,
  day: "2026-11-27",
  minutes: 610,
};

describe("meJournalChartModel", () => {
  it("표시 둘레 44px 안쪽을 누르면 해당 봉의 매수·매도 묶음을 모두 돌려주고 밖은 빈 배열을 돌려준다", () => {
    const clusters = [BUY_CLUSTER, SELL_CLUSTER_SAME_BAR];
    const points: ClusterScreenPoint[] = [
      { cluster: BUY_CLUSTER, x: 120, y: 180 },
      { cluster: SELL_CLUSTER_SAME_BAR, x: 120, y: 120 },
    ];

    expect(JOURNAL_MARKER_HIT_RADIUS_PX).toBe(44);
    expect(pickBarFillClustersAtPoint(clusters, 10, { x: 120, y: 180 }, points)).toEqual(clusters);
    expect(pickBarFillClustersAtPoint(clusters, 9, { x: 163, y: 180 }, points)).toEqual(clusters);
    expect(pickBarFillClustersAtPoint(clusters, 9, { x: 165, y: 180 }, points)).toEqual([]);
  });

  it("체결 상세 시트 모델이 평균가·합계 수량·금액과 체결 목록을 정확히 계산한다", () => {
    const sheet = buildPickedFillsSheet([BUY_CLUSTER], BAR_10, "5");
    expect(sheet).not.toBeNull();
    expect(sheet!.barLabel).toBe("10:10 봉");
    expect(sheet!.summaryLabel).toBe("매수 2건");
    expect(sheet!.totalQty).toBe(60);
    expect(sheet!.totalAmount).toBe(212_500 * 40 + 212_200 * 20);
    expect(sheet!.avgPrice).toBe(212_400);
    expect(sheet!.fills.map((fill) => [fill.timeLabel, fill.price, fill.qty])).toEqual([
      ["10:11:42", 212_500, 40],
      ["10:13:05", 212_200, 20],
    ]);
  });

  it("한 봉에 매수와 매도가 함께 있으면 둘 다 요약과 목록에 담는다", () => {
    const sheet = buildPickedFillsSheet([BUY_CLUSTER, SELL_CLUSTER_SAME_BAR], BAR_10, "5");
    expect(sheet).not.toBeNull();
    expect(sheet!.summaryLabel).toBe("매수 2건 · 매도 1건");
    expect(sheet!.fills).toHaveLength(3);
    expect(sheet!.fills.map((fill) => fill.side)).toEqual(["buy", "buy", "sell"]);
    expect(isSameJournalFill(BUY_1, BUY_1)).toBe(true);
    expect(isSameJournalFill(BUY_1, BUY_2)).toBe(false);
  });
});
