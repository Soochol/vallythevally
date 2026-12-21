import { describe, expect, test } from "vitest";
import type { Connection } from "../../api/connection";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import {
  buildHomeInvestorRows,
  buildIndexSummaryRows,
  buildIntradayChartGeometry,
  formatHomeRankingMetric,
  formatKstBriefDate,
  HOME_COMMUNITY_TABS,
  HOME_MARKET_TABS,
  HOME_RANKING_TABS,
  resolveHomeMarketMeta,
} from "./homeModel";

const kospiCard: MarketOverviewIndexCard = {
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "001",
      name: "코스피",
      level: 2650.12,
      changeRate: 0.85,
      breadth: { rising: 520, flat: 60, falling: 310, upperLimit: 3, lowerLimit: 1 },
      tradeValueEok: 85_000,
      volatility: { level: 18.4, changeRate: -1.2 },
    },
  },
  investors: {
    status: "ok",
    value: { individualEok: -15_600n, foreignEok: 12_480n, institutionEok: 3_120n },
  },
};

const kosdaqCard: MarketOverviewIndexCard = {
  context: { market: "kosdaq", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "101",
      name: "코스닥",
      level: 850.5,
      changeRate: -0.3,
      breadth: { rising: 400, flat: 40, falling: 500, upperLimit: 2, lowerLimit: 1 },
      tradeValueEok: 60_000,
      volatility: null,
    },
  },
  investors: {
    status: "ok",
    value: { individualEok: 640n, foreignEok: -640n, institutionEok: 0n },
  },
};

const flowCard: MarketOverviewFlowCard = {
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  period: "5",
  investors: {
    status: "ok",
    value: [{ date: "2026-11-09", individualEok: -400n, foreignEok: 100n, institutionEok: 300n }],
  },
  program: {
    status: "ok",
    value: [{ date: "2026-11-09", arbitrageEok: -20, nonArbitrageEok: 150, totalEok: 130 }],
  },
};

const kospiRuntime: SeriesRuntime = {
  id: "kospi",
  loading: false,
  error: null,
  data: {
    day: 20_766,
    dayLabel: "11-09",
    base: 2627.78,
    points: [
      { minute: 540, close: 2630, change: 2.22, pct: 0.08 },
      { minute: 570, close: 2645, change: 17.22, pct: 0.66 },
      { minute: 600, close: 2650.12, change: 22.34, pct: 0.85 },
    ],
    lastPrice: 2650.12,
    lastChange: 22.34,
    lastPct: 0.85,
    latestMinute: 600,
  },
};

describe("homeModel", () => {
  test("탭 정의가 요구한 순서와 경로를 따른다", () => {
    expect(HOME_MARKET_TABS.map((tab) => [tab.id, tab.symbol])).toEqual([
      ["kospi", "IDX:001"],
      ["kosdaq", "IDX:101"],
    ]);
    expect(HOME_RANKING_TABS.map((tab) => tab.label)).toEqual(["거래대금", "상승", "하락", "고래"]);
    expect(HOME_COMMUNITY_TABS.map((tab) => [tab.label, tab.boardPath])).toEqual([
      ["인기", "/board"],
      ["운영 추천", "/board?feed=picks"],
      ["공지", "/board?cat=notice"],
    ]);
  });

  test("buildIndexSummaryRows는 코스피·코스닥·VKOSPI·거래대금 4줄을 만든다", () => {
    const rows = buildIndexSummaryRows({
      kospiCard,
      kosdaqCard,
      intradaySeries: { kospi: kospiRuntime },
    });
    expect(rows.map((row) => row.id)).toEqual(["kospi", "kosdaq", "vkospi", "tradeValue"]);
    expect(rows[0]).toMatchObject({
      kind: "index",
      symbol: "IDX:001",
      level: 2650.12,
      changeRate: 0.85,
      direction: "up",
      prevClose: 2627.78,
      spark: [2630, 2645, 2650.12],
    });
    expect(rows[1]).toMatchObject({
      kind: "index",
      symbol: "IDX:101",
      level: 850.5,
      changeRate: -0.3,
      direction: "down",
    });
    expect(rows[2]).toMatchObject({
      kind: "stat",
      valueText: "18.40",
      secondaryText: "−1.20%",
      direction: "down",
      hasData: true,
    });
    expect(rows[3]).toMatchObject({
      kind: "stat",
      valueText: "8.5조",
      secondaryText: "코스닥 6.0조",
      direction: "flat",
      hasData: true,
    });
  });

  test("buildIntradayChartGeometry는 빈 배열·1점·평탄선·정상 시계열을 처리한다", () => {
    expect(buildIntradayChartGeometry([], 2600, 560, 160).empty).toBe(true);

    const single = buildIntradayChartGeometry([{ close: 2650 }], 2650, 560, 160);
    expect(single.empty).toBe(false);
    expect(single.baselineY).toBe(80);
    expect(single.linePath).toBe("M4.0 80.0 L556.0 80.0");

    const flat = buildIntradayChartGeometry([{ close: 2650 }, { close: 2650 }], 2650, 560, 160);
    expect(flat.baselineY).toBe(80);
    expect(flat.endY).toBe(80);

    const normal = buildIntradayChartGeometry(
      [{ close: 2600 }, { close: 2625 }, { close: 2650 }],
      2620,
      560,
      160,
    );
    expect(normal.empty).toBe(false);
    expect(normal.min).toBe(2600);
    expect(normal.max).toBe(2650);
    expect(normal.endX).toBe(556);
    expect(normal.endY).toBe(10);
    expect(normal.baselineY).toBeCloseTo(94, 0);
    expect(normal.areaPath.endsWith("Z")).toBe(true);
  });

  test("buildIntradayChartGeometry는 더 큰 높이에 맞춰 선·영역·기준선·끝점 Y를 비례 확대한다", () => {
    const points = [{ close: 2600 }, { close: 2650 }, { close: 2625 }];
    const baseHeight = buildIntradayChartGeometry(points, 2620, 560, 160);
    const taller = buildIntradayChartGeometry(points, 2620, 560, 280);

    expect(baseHeight.linePath).toBe("M4.0 150.0 L280.0 10.0 L556.0 80.0");
    expect(baseHeight.areaPath).toBe("M4.0 150.0 L280.0 10.0 L556.0 80.0 L556.0 150.0 L4.0 150.0 Z");
    expect(baseHeight.baselineY).toBe(94);
    expect(baseHeight.endY).toBe(80);

    expect(taller.empty).toBe(false);
    expect(taller.linePath).toBe("M4.0 270.0 L280.0 10.0 L556.0 140.0");
    expect(taller.areaPath).toBe("M4.0 270.0 L280.0 10.0 L556.0 140.0 L556.0 270.0 L4.0 270.0 Z");
    expect(taller.baselineY).toBe(166);
    expect(taller.endY).toBe(140);
  });

  test("buildHomeInvestorRows는 실시간 순매수와 프로그램 합계를 합쳐 최대 절댓값을 구한다", () => {
    const summary = buildHomeInvestorRows(kospiCard, flowCard);
    expect(summary.rows.map((row) => [row.subject, row.label, row.valueEok, row.direction])).toEqual([
      ["foreign", "외국인", 12_480, "up"],
      ["institution", "기관", 3_120, "up"],
      ["individual", "개인", -15_600, "down"],
      ["program", "프로그램", 130, "up"],
    ]);
    expect(summary.maxAbs).toBe(15_600);

    const emptySummary = buildHomeInvestorRows(undefined, undefined);
    expect(emptySummary.maxAbs).toBe(0);
    expect(emptySummary.rows.every((row) => row.valueEok === null && row.direction === "flat")).toBe(true);
  });

  test("formatHomeRankingMetric은 거래대금과 등락 탭 지표를 알맞게 만든다", () => {
    const tradeRow: RankingRow = {
      rank: 1,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 70_000,
      changeRate: 1.5,
      figures: { kind: "tradeAmount", tradeAmount: 900_000_000_000, volume: 1_000_000, placesGained: 0 },
    };
    expect(formatHomeRankingMetric("tradeAmount", tradeRow)).toEqual({
      primary: "9,000억",
      secondary: "70,000",
      rate: { text: "+1.50%", tone: "up" },
    });

    const gainerRow: RankingRow = {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 210_000,
      changeRate: 8.2,
      figures: { kind: "movers", priceChange: 15_900, volume: 700_000 },
    };
    expect(formatHomeRankingMetric("gainers", gainerRow)).toEqual({
      primary: "210,000",
      secondary: "+15,900",
      rate: { text: "+8.20%", tone: "up" },
    });
  });

  test("formatKstBriefDate와 resolveHomeMarketMeta는 KST 날짜와 장 상태를 계산한다", () => {
    const nowMs = Date.parse("2026-11-09T10:00:00+09:00");
    expect(formatKstBriefDate(nowMs)).toBe("11월 9일 (월)");

    const liveConn: Connection = {
      socket: "open",
      status: { realtime: "live", since: 1_794_186_000, backfilling: false },
    };
    const meta = resolveHomeMarketMeta({
      nowMs,
      selectedCard: kospiCard,
      fallbackCard: kospiCard,
      connection: liveConn,
      link: null,
    });
    expect(meta.dateLabel).toBe("11월 9일 (월)");
    expect(meta.sessionBadge).toEqual({ kind: "live", label: "정규장" });
    expect(meta.receivedAt).toBe(1_794_186_000);
  });
});
