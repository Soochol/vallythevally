import { expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { summarizeOverview } from "./overview";

const code = (value: string) => value as SymbolCode;

test("테마가 없으면 빈 요약을 돌려준다", () => {
  expect(summarizeOverview([])).toEqual({
    themeCount: 0,
    symbolCount: 0,
    rising: 0,
    flat: 0,
    falling: 0,
    tradedMillionWon: 0,
    strongest: null,
    weakest: null,
    chips: [],
  });
});

test("겹치는 종목은 한 번만 세고 missing은 제외하며 요약 없는 테마는 맨 뒤에 둔다", () => {
  const themes: HeatmapBoardTheme[] = [
    {
      id: "empty",
      name: "관찰 중",
      summary: null,
      members: [],
      missing: [code("999990")],
    },
    {
      id: "chips",
      name: "반도체",
      summary: { weightedRate: 2.5, tradedMillionWon: 500_000, rising: 1, flat: 1, falling: 0, leader: code("005930") },
      members: [
        { symbol: code("005930"), name: "삼성전자", price: 10_000, changeRate: 3.0, tradedMillionWon: 300_000 },
        { symbol: code("000660"), name: "SK하이닉스", price: 10_000, changeRate: 0, tradedMillionWon: 200_000 },
      ],
      missing: [code("999991")],
    },
    {
      id: "battery",
      name: "2차전지",
      summary: { weightedRate: -1.8, tradedMillionWon: 400_000, rising: 1, flat: 0, falling: 1, leader: code("005930") },
      members: [
        { symbol: code("005930"), name: "삼성전자", price: 10_000, changeRate: 3.0, tradedMillionWon: 300_000 },
        { symbol: code("086520"), name: "에코프로", price: 10_000, changeRate: -4.2, tradedMillionWon: 100_000 },
      ],
      missing: [],
    },
    {
      id: "unquoted",
      name: "시세없음",
      summary: null,
      members: [],
      missing: [code("999992")],
    },
  ];

  const overview = summarizeOverview(themes);
  expect(overview.themeCount).toBe(4);
  expect(overview.symbolCount).toBe(3);
  expect(overview.rising).toBe(1);
  expect(overview.flat).toBe(1);
  expect(overview.falling).toBe(1);
  expect(overview.tradedMillionWon).toBe(600_000);
  expect(overview.strongest?.id).toBe("chips");
  expect(overview.weakest?.id).toBe("battery");
  expect(overview.chips.map((chip) => [chip.id, chip.weightedRate])).toEqual([
    ["chips", 2.5],
    ["battery", -1.8],
    ["empty", null],
    ["unquoted", null],
  ]);
});

test("요약이 있는 테마가 하나뿐이면 weakest는 null이다", () => {
  const overview = summarizeOverview([
    {
      id: "only",
      name: "단독",
      summary: { weightedRate: 1.2, tradedMillionWon: 100_000, rising: 1, flat: 0, falling: 0, leader: code("005930") },
      members: [{ symbol: code("005930"), name: "삼성전자", price: 10_000, changeRate: 1.2, tradedMillionWon: 100_000 }],
      missing: [],
    },
  ]);
  expect(overview.strongest?.id).toBe("only");
  expect(overview.weakest).toBeNull();
});
