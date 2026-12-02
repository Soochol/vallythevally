import { expect, test } from "vitest";
import { CREATABLE_WINDOW_KINDS, WINDOW_KINDS } from "../../layout/kinds";
import { isPublicUnavailable } from "../../public-mode/PublicUnavailable";
import { isSymbolDropKind } from "../../stores/symbolDrag";
import { isSimilarLastRef, isSimilarWindowFilters } from "./similarShape";

const VALID_FILTERS = {
  align: true,
  pos: false,
  dtw: false,
  vol: "off",
  slope: "off",
  slope60: false,
  barPosition: false,
  dir: "all",
  period: "all",
  scope: "all",
} as const;

test("similarShape은 실존 날짜와 전체 필터 필드를 검증한다", () => {
  expect(isSimilarLastRef({ code: "005930", start: "2024-02-26", end: "2024-02-29" })).toBe(true);
  expect(isSimilarLastRef({ code: "005930", start: "2024-02-26", end: "2024-02-30" })).toBe(false);
  expect(isSimilarLastRef({ code: "005930", start: "2024-03-05", end: "2024-03-01" })).toBe(false);
  expect(isSimilarWindowFilters(VALID_FILTERS)).toBe(true);
  expect(isSimilarWindowFilters({})).toBe(false);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, vol: "invalid" })).toBe(false);
});

test("자리표시자 similar 창은 창 더하기·종목 드롭·공개 모드에 노출되지 않는다", () => {
  expect(WINDOW_KINDS.similar.link).toBe("sends");
  expect(CREATABLE_WINDOW_KINDS).not.toContain("similar");
  expect(isSymbolDropKind("similar")).toBe(false);
  expect(isPublicUnavailable("similar", true)).toBe(true);
});
