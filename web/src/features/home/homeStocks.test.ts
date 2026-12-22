import { describe, expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { RankingRow } from "../../api/generated/RankingRow";
import { buildHomeStocks, formatAmountWon } from "./homeStocks";

const row = (code: string, changeRate: number | null, figures: RankingRow["figures"], price: number | null = 1_000): RankingRow =>
  ({ rank: 1, code, name: code, price, changeRate, listed: true, figures }) as RankingRow;

const theme = (members: readonly { symbol: string; changeRate: number; tradedMillionWon: number | null }[]): HeatmapBoardTheme =>
  ({ id: "t", name: "테마", members: members.map((member) => ({ name: member.symbol, price: 900, ...member })) }) as unknown as HeatmapBoardTheme;

describe("홈 종목 합치기", () => {
  test("한 종목은 거래대금 순위의 등락률과 거래대금을 먼저 쓴다", () => {
    const stocks = buildHomeStocks({
      tradeAmount: [row("A", 3, { kind: "tradeAmount", tradeAmount: 5_000_000_000 } as RankingRow["figures"])],
      movers: [row("A", 2, { kind: "movers", volume: 10 } as RankingRow["figures"])],
      themes: [theme([{ symbol: "A", changeRate: 1, tradedMillionWon: 100 }])],
    });
    expect(stocks).toEqual([{ code: "A", name: "A", price: 1_000, rate: 3, amountWon: 5_000_000_000, approximate: false }]);
  });

  test("등락 순위에만 있는 종목은 가격과 거래량으로 어림한 거래대금을 표시한다", () => {
    const [stock] = buildHomeStocks({
      tradeAmount: [],
      movers: [row("B", -4, { kind: "movers", volume: 200_000 } as RankingRow["figures"])],
      themes: [],
    });
    expect(stock).toMatchObject({ amountWon: 200_000_000, approximate: true, rate: -4 });
  });

  test("등락 순위의 등락률을 쓰되 테마 판의 정확한 거래대금은 지킨다", () => {
    const [stock] = buildHomeStocks({
      tradeAmount: [],
      movers: [row("C", 7, { kind: "movers", volume: 1 } as RankingRow["figures"])],
      themes: [theme([{ symbol: "C", changeRate: 6, tradedMillionWon: 300 }])],
    });
    expect(stock).toMatchObject({ rate: 7, amountWon: 300_000_000, approximate: false });
  });

  test("등락률이나 거래대금이 없는 종목은 빼고 거래대금이 큰 순으로 놓는다", () => {
    const stocks = buildHomeStocks({
      tradeAmount: [row("X", null, { kind: "tradeAmount", tradeAmount: 9 } as RankingRow["figures"])],
      movers: [],
      themes: [
        theme([
          { symbol: "S", changeRate: 1, tradedMillionWon: 100 },
          { symbol: "L", changeRate: 1, tradedMillionWon: 900 },
          { symbol: "N", changeRate: 1, tradedMillionWon: null },
        ]),
      ],
    });
    expect(stocks.map((stock) => stock.code)).toEqual(["L", "S"]);
  });

  test("1억 원보다 작은 거래대금은 1억 미만이라고 쓴다", () => {
    expect(formatAmountWon(30_000_000)).toBe("1억 미만");
    expect(formatAmountWon(1_234_500_000_000)).toBe("1.2조");
  });
});
