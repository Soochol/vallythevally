import { expect, test } from "vitest";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_PRICE_WIDTH, LIST_RATE_WIDTH } from "../list/listRow";
import { fitScreenerColumns, SCREENER_EXTRA_WIDTH } from "./ScreenerColumnPicker";

const BASE = LIST_EDGE * 2 + 96 + LIST_COLUMN_GAP + LIST_PRICE_WIDTH + LIST_COLUMN_GAP + LIST_RATE_WIDTH;
const extra = (column: keyof typeof SCREENER_EXTRA_WIDTH) => LIST_COLUMN_GAP + SCREENER_EXTRA_WIDTH[column];

test("스크리너 추가 열도 선언한 우선순위대로 숨겨 좁은 뒤 열이 앞 열 자리를 차지하지 않는다", () => {
  const chosen = ["tradedMillionWon", "viCount"] as const;
  expect(fitScreenerColumns(chosen, BASE + extra("tradedMillionWon") + extra("viCount"))).toBe(chosen);
  expect(fitScreenerColumns(chosen, BASE + extra("tradedMillionWon"))).toEqual(["tradedMillionWon"]);
  expect(fitScreenerColumns(chosen, BASE + extra("viCount"))).toEqual([]);
  expect(fitScreenerColumns(chosen, 0)).toBe(chosen);
});
