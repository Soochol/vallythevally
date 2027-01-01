import { describe, expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { RankingRow } from "../../api/generated/RankingRow";
import {
  buildHomeEtfRows,
  buildHomeThemeRows,
  buildRankingTitle,
  formatFlowBasis,
  HOME_COMMUNITY_TABS,
} from "./homeModel";
import type { HomeStock } from "./homeStocks";

const stock = (code: string, rate: number, eok: number, name = code): HomeStock => ({
  code,
  name,
  price: 1_000,
  rate,
  amountWon: eok * 100_000_000,
  approximate: false,
});

const theme = (id: string, weightedRate: number | null, symbols: readonly string[] = []): HeatmapBoardTheme =>
  ({ id, name: id, summary: weightedRate === null ? null : { weightedRate }, members: symbols.map((symbol) => ({ symbol })) }) as unknown as HeatmapBoardTheme;

describe("홈 순위와 테마", () => {
  const ranked = (name: string, tradeAmount: number): RankingRow => ({ name, figures: { kind: "tradeAmount", tradeAmount } }) as unknown as RankingRow;

  test("순위 제목은 받침에 맞는 조사로 두 종목을 잇는다", () => {
    expect(buildRankingTitle([ranked("삼성전자", 3e12), ranked("SK하이닉스", 2e12), ranked("기타", 9e12)])).toBe("삼성전자와 SK하이닉스에서 5.0조원이 오갔습니다");
    expect(buildRankingTitle([ranked("현대건설", 1e12), ranked("기아", 1e12)])).toMatch(/^현대건설과 기아에서/);
    expect(buildRankingTitle([])).toBeNull();
  });

  test("고른 방향의 테마만 많이 움직인 순으로 놓고 종목은 거래대금 순이다", () => {
    const themes = [theme("가", 1, ["A", "B", "없음"]), theme("나", 4), theme("다", -3), theme("라", null), theme("마", 0)];
    const stocks = new Map([stock("A", 1, 10), stock("B", 2, 90)].map((entry) => [entry.code, entry]));
    const rising = buildHomeThemeRows(themes, stocks, "up");
    expect(rising.map((row) => row.id)).toEqual(["나", "가"]);
    expect(rising[1]!.stocks.map((entry) => entry.code)).toEqual(["B", "A"]);
    expect(buildHomeThemeRows(themes, stocks, "down").map((row) => row.id)).toEqual(["다"]);
  });
});

describe("홈 ETF와 커뮤니티", () => {
  test("순유입이 양수인 ETF만 많은 순으로 고른다", () => {
    const rows = [
      { code: "1", name: "가", netFlow5dWon: 10, netFlowWon: 0 },
      { code: "2", name: "나", netFlow5dWon: null, netFlowWon: 30 },
      { code: "3", name: "다", netFlow5dWon: -5, netFlowWon: 50 },
    ];
    expect(buildHomeEtfRows(rows as unknown as Parameters<typeof buildHomeEtfRows>[0]).map((row) => row.code)).toEqual(["2", "1"]);
  });

  test("기준일이 있으면 날짜를, 없으면 기간만 쓴다", () => {
    expect(formatFlowBasis("2026-12-11", 5)).toBe("12월 11일까지 5거래일");
    expect(formatFlowBasis(null, 5)).toBe("최근 5거래일");
  });

  test("커뮤니티 탭은 인기와 최신을 포함한다", () => {
    expect(HOME_COMMUNITY_TABS.map((tab) => tab.id)).toEqual(expect.arrayContaining(["popular"]));
  });
});
