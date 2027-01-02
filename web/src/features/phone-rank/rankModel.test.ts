import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildRankQuery,
  buildWhaleRankingRows,
  formatRankingFreshness,
  marketForRankSlice,
  RANK_SLICES,
  rankFigureOf,
  selectRankQuoteCodes,
  whaleFigureOf,
} from "./rankModel";

const sampleRow = (
  rank: number,
  code: string,
  name: string,
  price: number,
  changeRate: number,
  tradeAmount: number,
  listed = true,
): RankingRow => ({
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

const makeLiveQuote = (symbol: string, tradedMillionWon: number): Quote => ({
  symbol,
  price: 193_500,
  change: -4_000,
  changeRate: -2.03,
  volume: 5_000_000,
  tradedMillionWon,
  open: 197_700,
  high: 198_800,
  low: 189_300,
  t: 1_794_186_000,
  source: "realtime",
  venue: "combined",
});

describe("phone-rank domain model", () => {
  it("exposes 5 ranking slices in approved order", () => {
    expect(RANK_SLICES.map((s) => [s.id, s.label])).toEqual([
      ["tradeAmount", "거래대금"],
      ["gainers", "상승"],
      ["losers", "하락"],
      ["whale", "고래"],
      ["program", "프로그램"],
    ]);
  });

  it("builds ranking request parameters and defaults program market from all to kospi", () => {
    expect(buildRankQuery("tradeAmount", "combined", "all")).toEqual({
      kind: "tradeAmount",
      market: "all",
      venue: "combined",
      excludes: { etfEtn: true, preferred: false },
      excludeManaged: false,
    });

    const program = buildRankQuery("program", "krx", "all", "netSell");
    expect(program.kind).toBe("program");
    if (program.kind === "program") {
      expect(program.market).toBe("kospi");
      expect(program.venue).toBe("krx");
      expect(program.direction).toBe("netSell");
    }

    expect(marketForRankSlice("program", "all")).toBe("kospi");
    expect(marketForRankSlice("program", "kosdaq")).toBe("kosdaq");
    expect(marketForRankSlice("tradeAmount", "all")).toBe("all");
  });

  it("caps quote subscriptions to 24 symbols while excluding unlisted rows", () => {
    const rows = Array.from({ length: 40 }, (_, index) =>
      sampleRow(
        index + 1,
        String(100_000 + index),
        `종목 ${index + 1}`,
        10_000,
        1.0,
        100_000_000,
        index !== 1,
      ),
    );
    const codes = selectRankQuoteCodes(rows, 50);
    expect(codes).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(codes).not.toContain("100001");
  });

  it("formats subtext per ranking slice cleanly", () => {
    const tradeRow = sampleRow(1, "005930", "삼성전자", 193_500, -2.03, 980_000_000_000);
    expect(rankFigureOf("tradeAmount", tradeRow)).toEqual({ text: "9,800억", direction: null });
    expect(
      rankFigureOf("tradeAmount", tradeRow, makeLiveQuote("005930", 1_000_000)),
    ).toEqual({ text: "1.0조", direction: null });

    const moverRow: RankingRow = {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 3.12,
      figures: { kind: "movers", priceChange: 6_500, volume: 4_000_000 },
    };
    expect(rankFigureOf("gainers", moverRow)).toBeNull();
    expect(
      rankFigureOf("gainers", moverRow, makeLiveQuote("000660", 864_000)),
    ).toEqual({ text: "8,640억", direction: null });

    const progAmountRow: RankingRow = {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 214_500,
      changeRate: 3.12,
      figures: { kind: "netAmounts", net: 1_500_000_000, buy: 2_000_000_000, sell: 500_000_000 },
    };
    expect(rankFigureOf("program", progAmountRow)).toEqual({ text: "+15.00억", direction: "up" });

    const progSellRow: RankingRow = {
      rank: 2,
      code: "035420",
      name: "NAVER",
      listed: true,
      price: 198_000,
      changeRate: -0.75,
      figures: { kind: "netAmounts", net: -950_000_000, buy: 200_000_000, sell: 1_150_000_000 },
    };
    expect(rankFigureOf("program", progSellRow)).toEqual({ text: "−9.50억", direction: "down" });

    const progQtyRow: RankingRow = {
      rank: 3,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 193_500,
      changeRate: -2.03,
      figures: { kind: "netQuantities", net: -12_500, buy: 10_000, sell: 22_500 },
    };
    expect(rankFigureOf("program", progQtyRow)).toEqual({ text: "−12,500주", direction: "down" });
  });

  it("builds whale ranking rows ordered by net amount and formats whale subtext", () => {
    const events: WhaleEvent[] = [
      { id: 1, at: 1_700_000_100, symbol: "005930", side: "sell", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      { id: 2, at: 1_700_000_120, symbol: "000660", side: "buy", price: 210_000, quantity: 3_000, amountWon: 630_000_000 },
    ];
    const summaries = new Map<string, WhaleStockSummary>([
      [
        "005930",
        {
          symbol: "005930",
          buyCount: 0,
          sellCount: 2,
          buyWon: 0,
          sellWon: 300_000_000,
          netWon: -300_000_000,
          maxBuyWon: 0,
          maxSellWon: 156_000_000,
          lastPrice: 78_000,
          lastAt: 1_700_000_100,
          tiers: [],
        },
      ],
      [
        "000660",
        {
          symbol: "000660",
          buyCount: 3,
          sellCount: 1,
          buyWon: 800_000_000,
          sellWon: 100_000_000,
          netWon: 700_000_000,
          maxBuyWon: 630_000_000,
          maxSellWon: 100_000_000,
          lastPrice: 210_000,
          lastAt: 1_700_000_120,
          tiers: [],
        },
      ],
    ]);
    const rows = buildWhaleRankingRows(events, summaries, (code) =>
      code === "000660" ? "SK하이닉스" : "삼성전자",
    );
    expect(rows.map((r) => [r.rank, r.code, r.name])).toEqual([
      [1, "000660", "SK하이닉스"],
      [2, "005930", "삼성전자"],
    ]);
    expect(whaleFigureOf(rows[0]!)).toEqual({ text: "+7.00억", direction: "up" });
    expect(whaleFigureOf(rows[1]!)).toEqual({ text: "−3.00억", direction: "down" });
  });

  it("formats neutral data age labels", () => {
    expect(formatRankingFreshness(null, 1000)).toBeNull();
    expect(formatRankingFreshness(1000, 1000)).toBe("방금");
    expect(formatRankingFreshness(988, 1000)).toBe("12초 전 자료");
    expect(formatRankingFreshness(880, 1000)).toBe("2분 전 자료");
  });
});
