import { describe, expect, it } from "vitest";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildExploreRanking,
  buildWhaleRankingRows,
  EXPLORE_PREVIEW_LIMIT,
  EXPLORE_RANKING_SLICES,
  EXPLORE_SHORTCUTS,
  formatRankingFreshness,
  selectPreviewQuoteCodes,
  sortRankingRows,
  sortWhaleRankingRows,
} from "./exploreModel";

const sampleRow = (rank: number, code: string, name: string, price: number, changeRate: number, tradeAmount: number, listed = true): RankingRow => ({
  rank,
  code,
  name,
  listed,
  price,
  changeRate,
  figures: {
    kind: "tradeAmount",
    tradeAmount,
    volume: 100_000 * rank,
    placesGained: 0,
  },
});

describe("phone-explore domain model", () => {
  it("exposes 8 shortcuts and 5 ranking slices in approved order", () => {
    expect(EXPLORE_SHORTCUTS.map((s) => s.label)).toEqual([
      "스크리너",
      "순위",
      "수급",
      "히트맵",
      "ETF",
      "장전",
      "테마",
      "유사 패턴",
    ]);
    expect(EXPLORE_RANKING_SLICES.map((s) => s.label)).toEqual([
      "거래대금",
      "상승",
      "하락",
      "고래",
      "프로그램",
    ]);
  });

  it("builds ranking request parameters using rankingChoices rules", () => {
    const tradeAmount = buildExploreRanking("tradeAmount", "combined", "all");
    expect(tradeAmount).toEqual({
      kind: "tradeAmount",
      market: "all",
      venue: "combined",
      excludes: { etfEtn: true, preferred: false },
      excludeManaged: false,
    });

    const program = buildExploreRanking("program", "krx", "all");
    expect(program.kind).toBe("program");
    if (program.kind === "program") {
      expect(program.market).toBe("kospi");
      expect(program.venue).toBe("krx");
      expect(program.direction).toBe("netBuy");
    }
  });

  it("caps preview quote subscriptions to visible rows and 24-symbol budget while excluding unlisted rows", () => {
    const rows = Array.from({ length: 40 }, (_, index) =>
      sampleRow(index + 1, String(100_000 + index), `종목 ${index + 1}`, 10_000, 1.0, 100_000_000, index !== 1),
    );
    const previewCodes = selectPreviewQuoteCodes(rows, EXPLORE_PREVIEW_LIMIT);
    expect(previewCodes).toHaveLength(EXPLORE_PREVIEW_LIMIT);
    expect(previewCodes).not.toContain("100001");

    const expandedCodes = selectPreviewQuoteCodes(rows, 50);
    expect(expandedCodes).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  });

  it("sorts ranking rows by price, rate, and figure columns", () => {
    const rows = [
      sampleRow(1, "005930", "삼성전자", 70_000, 0.5, 500_000_000),
      sampleRow(2, "000660", "SK하이닉스", 210_000, 3.2, 900_000_000),
      sampleRow(3, "035420", "NAVER", 190_000, -1.4, 300_000_000),
    ];
    expect(sortRankingRows(rows, { key: "tradeAmount", direction: "desc" }).map((r) => r.code)).toEqual([
      "000660",
      "005930",
      "035420",
    ]);
    expect(sortRankingRows(rows, { key: "price", direction: "asc" }).map((r) => r.code)).toEqual([
      "005930",
      "035420",
      "000660",
    ]);
    expect(sortRankingRows(rows, { key: "changeRate", direction: "desc" }).map((r) => r.code)).toEqual([
      "000660",
      "005930",
      "035420",
    ]);
  });

  it("builds and sorts whale ranking rows by net amount", () => {
    const events: WhaleEvent[] = [
      { id: 1, at: 1_700_000_100, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      { id: 2, at: 1_700_000_120, symbol: "000660", side: "buy", price: 210_000, quantity: 3_000, amountWon: 630_000_000 },
    ];
    const summaries = new Map<string, WhaleStockSummary>([
      ["005930", { symbol: "005930", buyCount: 2, sellCount: 0, buyWon: 300_000_000, sellWon: 0, netWon: 300_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_700_000_100, tiers: [] }],
      ["000660", { symbol: "000660", buyCount: 3, sellCount: 1, buyWon: 800_000_000, sellWon: 100_000_000, netWon: 700_000_000, maxBuyWon: 630_000_000, maxSellWon: 100_000_000, lastPrice: 210_000, lastAt: 1_700_000_120, tiers: [] }],
    ]);
    const rows = buildWhaleRankingRows(events, summaries, (code) => (code === "000660" ? "SK하이닉스" : "삼성전자"));
    expect(rows.map((r) => [r.rank, r.code, r.name])).toEqual([
      [1, "000660", "SK하이닉스"],
      [2, "005930", "삼성전자"],
    ]);
    expect(sortWhaleRankingRows(rows, { key: "totalCount", direction: "asc" }).map((r) => r.code)).toEqual([
      "005930",
      "000660",
    ]);
  });

  it("formats neutral data age labels", () => {
    expect(formatRankingFreshness(null, 1000)).toBeNull();
    expect(formatRankingFreshness(1000, 1000)).toBe("방금");
    expect(formatRankingFreshness(988, 1000)).toBe("12초 전 자료");
    expect(formatRankingFreshness(880, 1000)).toBe("2분 전 자료");
  });
});
