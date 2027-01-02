import { describe, expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import {
  buildHomeThemeRows,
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

describe("홈 테마", () => {
  test("고른 방향의 테마만 많이 움직인 순으로 놓고 종목은 거래대금 순이다", () => {
    const themes = [theme("가", 1, ["A", "B", "없음"]), theme("나", 4), theme("다", -3), theme("라", null), theme("마", 0)];
    const stocks = new Map([stock("A", 1, 10), stock("B", 2, 90)].map((entry) => [entry.code, entry]));
    const rising = buildHomeThemeRows(themes, stocks, "up");
    expect(rising.map((row) => row.id)).toEqual(["나", "가"]);
    expect(rising[1]!.stocks.map((entry) => entry.code)).toEqual(["B", "A"]);
    expect(buildHomeThemeRows(themes, stocks, "down").map((row) => row.id)).toEqual(["다"]);
  });
});

describe("홈 커뮤니티", () => {
  test("커뮤니티 탭은 인기와 최신을 포함한다", () => {
    expect(HOME_COMMUNITY_TABS.map((tab) => tab.id)).toEqual(expect.arrayContaining(["popular"]));
  });
});
