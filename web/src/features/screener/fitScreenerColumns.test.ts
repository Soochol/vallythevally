import { expect, test } from "vitest";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_MARK_WIDTH, LIST_PRICE_WIDTH } from "../list/listRow";
import { fitScreenerColumns, MINUTE_MATCH_WIDTH, SCREENER_EXTRA_WIDTH, SCREENER_NAME_MIN, type ScreenerFitMetrics } from "./ScreenerColumnPicker";

const BASE = LIST_EDGE * 2 + LIST_MARK_WIDTH + LIST_COLUMN_GAP + SCREENER_NAME_MIN + LIST_COLUMN_GAP + LIST_PRICE_WIDTH;
const METRICS: ScreenerFitMetrics = { edgePx: LIST_EDGE, rowFontPx: 14, matched: "day" };
const extra = (column: keyof typeof SCREENER_EXTRA_WIDTH) => LIST_COLUMN_GAP + SCREENER_EXTRA_WIDTH[column];

test("스크리너 추가 열도 선언한 우선순위대로 숨겨 좁은 뒤 열이 앞 열 자리를 차지하지 않는다", () => {
  const chosen = ["programNetMillionWon", "viCount"] as const;
  expect(fitScreenerColumns(chosen, BASE + extra("programNetMillionWon") + extra("viCount"), METRICS)).toBe(chosen);
  expect(fitScreenerColumns(chosen, BASE + extra("programNetMillionWon"), METRICS)).toEqual(["programNetMillionWon"]);
  expect(fitScreenerColumns(chosen, BASE + extra("viCount"), METRICS)).toEqual([]);
  expect(fitScreenerColumns(chosen, 0, METRICS)).toBe(chosen);
});

test("프로그램·고래·VI 열은 384px 창에 모두 들어가고 320px 창에는 프로그램 열이 남는다", () => {
  const chosen = ["programNetMillionWon", "whaleNetMillionWon", "viCount"] as const;
  expect(fitScreenerColumns(chosen, 384, METRICS)).toBe(chosen);
  expect(fitScreenerColumns(chosen, 320, METRICS)).toEqual(["programNetMillionWon"]);
});

test("분봉 결과의 기준 봉 열은 그리는 폭으로 들어갈 자리를 잰다", () => {
  const chosen = ["matchedDate"] as const;
  const needed = BASE + LIST_COLUMN_GAP + MINUTE_MATCH_WIDTH;
  expect(fitScreenerColumns(chosen, needed, { ...METRICS, matched: "minute" })).toBe(chosen);
  expect(fitScreenerColumns(chosen, needed - 1, { ...METRICS, matched: "minute" })).toEqual([]);
});
