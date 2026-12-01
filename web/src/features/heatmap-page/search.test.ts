import { expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SnapshotRow } from "./arrange";
import { dimmedCodesForTheme, filterThemeRows, matchesSearchRow, normalizeSearchQuery } from "./search";

const code = (value: string) => value as SymbolCode;

const ROWS: readonly SnapshotRow[] = [
  { code: code("005930"), name: "삼성전자", price: 10_000, changeRate: 2.0, tradedMillionWon: 300_000 },
  { code: code("000660"), name: "SK하이닉스", price: 10_000, changeRate: -1.0, tradedMillionWon: 200_000 },
  { code: code("035420"), name: "NAVER", price: 10_000, changeRate: 0.5, tradedMillionWon: 100_000 },
];

test("검색어 정규화는 앞뒤 공백을 빼고 소문자로 바꾼다", () => {
  expect(normalizeSearchQuery("  SK하이닉스  ")).toBe("sk하이닉스");
  expect(normalizeSearchQuery("   ")).toBe("");
});

test("빈 검색어에서는 모든 종목이 맞고 흐리는 종목이 없다", () => {
  expect(matchesSearchRow("반도체", ROWS[0]!, "")).toBe(true);
  expect(filterThemeRows("반도체", ROWS, "  ")).toEqual(ROWS);
  expect(dimmedCodesForTheme("반도체", ROWS, "")).toEqual(new Set());
});

test("종목 이름·코드·대소문자로 거르고 맞지 않는 종목만 흐린다", () => {
  expect(filterThemeRows("반도체", ROWS, "sk").map((row) => row.code)).toEqual([code("000660")]);
  expect(filterThemeRows("반도체", ROWS, "naver").map((row) => row.code)).toEqual([code("035420")]);
  expect(filterThemeRows("반도체", ROWS, "005930").map((row) => row.code)).toEqual([code("005930")]);
  expect(dimmedCodesForTheme("반도체", ROWS, "005930")).toEqual(new Set([code("000660"), code("035420")]));
  expect(dimmedCodesForTheme("반도체", ROWS, "없는종목")).toEqual(new Set([code("005930"), code("000660"), code("035420")]));
});

test("테마 이름이 검색어에 맞으면 그 테마의 모든 종목이 맞고 흐리지 않는다", () => {
  expect(matchesSearchRow("AI 반도체", ROWS[2]!, "ai")).toBe(true);
  expect(filterThemeRows("AI 반도체", ROWS, "ai")).toEqual(ROWS);
  expect(dimmedCodesForTheme("AI 반도체", ROWS, "반도체")).toEqual(new Set());
});
