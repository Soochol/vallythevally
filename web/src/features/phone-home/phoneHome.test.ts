import { describe, expect, it } from "vitest";
import type { MarketOverviewBrokerBook } from "../../api/generated/MarketOverviewBrokerBook";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { Quote } from "../../api/generated/Quote";
import type { WatchMicroRow } from "../../api/generated/WatchMicroRow";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { parseHomeSnapshot } from "./cache";
import {
  buildIndexCards,
  formatIndexRate,
  resolveConnectionBadge,
} from "./model";
import { formatMoverSignalBadge, rankHomeMovers } from "./movers";
import type { HomeSnapshot } from "./types";

const BASE_CONTEXT = {
  market: "kospi" as const,
  phase: "regular" as const,
  receivedAt: 1_794_186_000,
  source: "kiwoom" as const,
};

const SAMPLE_KOSPI_CARD: MarketOverviewIndexCard = {
  context: BASE_CONTEXT,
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
    value: {
      individualEok: -15_600n,
      foreignEok: 12_480n,
      institutionEok: 3_120n,
    },
  },
};

function makeQuote(symbol: string, price: number, changeRate: number): Quote {
  return {
    symbol,
    price,
    change: Math.round((price * changeRate) / 100),
    changeRate,
    volume: 1_200_000,
    t: 1_794_186_000,
    source: "realtime",
    venue: "combined",
  };
}

describe("phone-home cache boundary parser", () => {
  it("accepts a valid snapshot and rejects corrupted or wrong-version payloads", () => {
    const valid: HomeSnapshot = {
      version: 1,
      savedAt: 1_794_186_000_000,
      indices: [
        {
          id: "kospi",
          symbol: "IDX:001",
          name: "코스피",
          level: 2650.12,
          changeRate: 0.85,
          direction: "up",
        },
      ],
      phase: "regular",
      movers: [
        {
          symbol: "000660",
          name: "SK하이닉스",
          price: 214_500,
          changeRate: 1.66,
          direction: "up",
          axes: [
            { key: "whale", label: "고래", direction: "up", strength: 0.9 },
            { key: "program", label: "프로그램", direction: "up", strength: 0.7 },
          ],
          evidenceText: "고래 +38억 · 프로그램 +12억",
          consensusSummary: "5축 중 2 매수 · 비용 높음",
          costTier: "high",
          crossConfirmed: true,
        },
      ],
    };

    expect(parseHomeSnapshot(valid)).toEqual(valid);
    expect(parseHomeSnapshot(null)).toBeNull();
    expect(parseHomeSnapshot({ ...valid, version: 2 })).toBeNull();
    expect(parseHomeSnapshot({ ...valid, indices: [] })).toBeNull();
    expect(parseHomeSnapshot({ ...valid, movers: [...valid.movers, ...valid.movers, ...valid.movers, ...valid.movers] })).toBeNull();
    expect(parseHomeSnapshot({ ...valid, phase: "after" })).toBeNull();
    expect(parseHomeSnapshot({ ...valid, indices: [{ ...valid.indices[0], id: "kospi200" }] })).toBeNull();
  });
});

describe("phone-home movers multi-axis ranking", () => {
  it("ranks multi-axis cross-confirmed signals ahead of a larger single-axis price jump and caps at 3", () => {
    const symbols = ["005930", "000660", "035420", "051910", "028260"];
    const symbolNames = new Map([
      ["005930", "삼성전자"],
      ["000660", "SK하이닉스"],
      ["035420", "NAVER"],
      ["051910", "LG화학"],
      ["028260", "삼성물산"],
    ]);
    const quotes = new Map<string, Quote>([
      ["005930", makeQuote("005930", 85_000, 9.5)],
      ["000660", makeQuote("000660", 214_500, 1.8)],
      ["035420", makeQuote("035420", 198_000, -1.4)],
      ["051910", makeQuote("051910", 312_000, -2.2)],
      ["028260", makeQuote("028260", 130_000, 0.2)],
    ]);
    const microRows = new Map<string, WatchMicroRow>([
      ["000660", { symbol: "000660", whaleNetMillionWon: 3_800, programNetMillionWon: 1_200 }],
      ["035420", { symbol: "035420", whaleNetMillionWon: -2_400, programNetMillionWon: -1_800 }],
      ["051910", { symbol: "051910", programNetMillionWon: -900 }],
    ]);
    const whaleSummaries = new Map<string, WhaleStockSummary>([
      [
        "051910",
        {
          symbol: "051910",
          buyCount: 1,
          sellCount: 4,
          buyWon: 200_000_000,
          sellWon: 1_600_000_000,
          netWon: -1_400_000_000,
          maxBuyWon: 200_000_000,
          maxSellWon: 500_000_000,
          lastPrice: 312_000,
          lastAt: 1_794_186_000,
          tiers: [],
        },
      ],
    ]);
    const brokerBook: MarketOverviewBrokerBook = {
      totalBidRemaining: 3_000_000,
      totalAskRemaining: 2_000_000,
      buyPressurePct: 60,
      topBuyPressure: [{ code: "000660", name: "SK하이닉스", changeRate: 1.8, bidAskRatio: 185, netRemaining: 410_000 }],
      topSellPressure: [{ code: "035420", name: "NAVER", changeRate: -1.4, bidAskRatio: 48, netRemaining: -250_000 }],
      foreignLeaders: [{ code: "000660", name: "SK하이닉스", changeRate: 1.8, netEok: 2_150 }],
      programLeaders: [{ code: "000660", name: "SK하이닉스", changeRate: 1.8, netEok: 1_120 }],
    };
    const streakBoards = [
      {
        buying: {
          foreign: [{ code: "000660", name: "SK하이닉스", days: 4n, netEok: 420, netShares: 2000n, periodChangeRate: 3.1 }],
          institution: [{ code: "000660", name: "SK하이닉스", days: 3n, netEok: 310, netShares: 1500n, periodChangeRate: 2.0 }],
        },
        selling: {
          foreign: [{ code: "035420", name: "NAVER", days: -3n, netEok: -210, netShares: -1000n, periodChangeRate: -2.5 }],
          institution: [{ code: "051910", name: "LG화학", days: -2n, netEok: -180, netShares: -800n, periodChangeRate: -1.9 }],
        },
      },
    ];

    const movers = rankHomeMovers({
      symbols,
      symbolNames,
      quotes,
      microRows,
      whaleSummaries,
      brokerBook,
      streakBoards,
    });

    expect(movers).toHaveLength(3);
    expect(movers.map((item) => item.symbol)).toEqual(["000660", "035420", "051910"]);
    expect(movers[0]!.crossConfirmed).toBe(true);
    expect(movers[0]!.costTier).toBe("high");
    expect(movers[0]!.axes).toHaveLength(5);
    expect(movers[0]!.consensusSummary).toContain("5축 중 5 매수");
    expect(movers[0]!.consensusSummary).toContain("비용 높음");
    expect(formatMoverSignalBadge(movers[0]!.axes, movers[0]!.crossConfirmed)).toBe("5축 모두 매수");
    expect(formatMoverSignalBadge(movers[1]!.axes, movers[1]!.crossConfirmed)).toBe("4축 매도");
    expect(formatMoverSignalBadge(movers[0]!.axes, false)).toBeNull();
    expect(formatIndexRate(0.85)).toBe("▲ 0.85%");
    expect(formatIndexRate(-0.3)).toBe("▼ 0.30%");
    expect(formatIndexRate(0)).toBe("0.00%");
    expect(movers[0]!.evidenceText).toContain("고래");
    expect(movers[0]!.evidenceText).toContain("프로그램");
    expect(movers[0]!.evidenceText).toContain("창구");
  });

  it("excludes index codes and marks single-axis moves as not cross-confirmed", () => {
    const movers = rankHomeMovers({
      symbols: ["IDX:001", "005930"],
      symbolNames: new Map([["005930", "삼성전자"]]),
      quotes: new Map([["005930", makeQuote("005930", 80_000, 3.2)]]),
      microRows: new Map(),
      whaleSummaries: new Map(),
      brokerBook: null,
      streakBoards: [],
    });

    expect(movers).toHaveLength(1);
    expect(movers[0]!.symbol).toBe("005930");
    expect(movers[0]!.crossConfirmed).toBe(false);
    expect(movers[0]!.costTier).toBe("low");
    expect(movers[0]!.consensusSummary).toBe("단일 축 · 비용 낮음");
  });
});

describe("phone-home model builders", () => {
  it("코스피와 코스닥 지수를 개요, 분봉, 저장본 순으로 채운다", () => {
    const saved = [{ id: "kosdaq", symbol: "IDX:101", name: "코스닥", level: 840, changeRate: 0, direction: "flat" }] as const;
    const live = buildIndexCards({ kospiCard: SAMPLE_KOSPI_CARD, kosdaqCard: undefined, intradaySeries: {}, cached: saved });
    expect(live.map((card) => [card.id, card.symbol, card.level, card.direction])).toEqual([
      ["kospi", "IDX:001", 2650.12, "up"],
      ["kosdaq", "IDX:101", 840, "flat"],
    ]);

    const [, kosdaq] = buildIndexCards({
      kospiCard: undefined,
      kosdaqCard: undefined,
      intradaySeries: {
        kosdaq: {
          id: "kosdaq",
          loading: false,
          error: null,
          data: { day: 20_766, dayLabel: "11-09", base: 850, points: [], lastPrice: 846, lastChange: -4, lastPct: -0.47, latestMinute: 600 },
        },
      },
      cached: saved,
    });
    expect([kosdaq!.level, kosdaq!.direction]).toEqual([846, "down"]);
  });

  it("produces strictly neutral connection badges with no broker or outage wording", () => {
    const forbidden = /키움|한투|증권|점검|장애/;
    const cases = [
      resolveConnectionBadge({
        connection: { socket: "open", status: { realtime: "live", since: 1, backfilling: false } },
        link: null,
        phase: "regular",
      }),
      resolveConnectionBadge({
        connection: { socket: "open", status: { realtime: "live", since: 1, backfilling: false } },
        link: null,
        phase: "preMarket",
      }),
      resolveConnectionBadge({
        connection: { socket: "open", status: { realtime: "live", since: 1, backfilling: false } },
        link: null,
        phase: "closed",
      }),
      resolveConnectionBadge({
        connection: { socket: "connecting" },
        link: null,
        phase: null,
      }),
      resolveConnectionBadge({
        connection: { socket: "closed" },
        link: null,
        phase: null,
      }),
    ];

    expect(cases.map((badge) => badge.label)).toEqual([
      "정규장",
      "장전",
      "장 마감",
      "실시간 아님",
      "연결 안 됨",
    ]);
    for (const badge of cases) {
      expect(badge.label).not.toMatch(forbidden);
    }
  });
});
