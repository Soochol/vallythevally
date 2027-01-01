import { expect, test } from "vitest";
import { canCreateWindow, CREATABLE_WINDOW_KINDS, WINDOW_KINDS, windowId } from "../kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { isSymbolDropKind } from "../../stores/symbolDrag";
import { isSimilarLastRef, isSimilarWindowFilters, readSimilarWindowFilters } from "./similarShape";

const VALID_FILTERS = {
  align: true,
  pos: false,
  dtw: false,
  vol: "off",
  slope: "off",
  slope60: false,
  barPosition: false,
  dir: "all",
  period: "5y",
  scope: "all",
} as const;

test("similarShape은 실존 날짜와 전체 필터 필드를 검증한다", () => {
  expect(isSimilarLastRef({ code: "005930", start: "2024-02-26", end: "2024-02-29" })).toBe(true);
  expect(isSimilarLastRef({ code: "005930", start: "2024-02-26", end: "2024-02-30" })).toBe(false);
  expect(isSimilarLastRef({ code: "005930", start: "2024-03-05", end: "2024-03-01" })).toBe(false);
  expect(isSimilarWindowFilters(VALID_FILTERS)).toBe(true);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, exclude: ["etf", "preferred"] })).toBe(true);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, sameDates: true })).toBe(true);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, sameDates: "on" })).toBe(false);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, exclude: ["managed"] })).toBe(false);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, exclude: "etf" })).toBe(false);
  expect(isSimilarWindowFilters({})).toBe(false);
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, vol: "invalid" })).toBe(false);
});

test("저장된 옛 기간 값은 전체를 5년, 6개월을 1년으로 읽는다", () => {
  expect(isSimilarWindowFilters({ ...VALID_FILTERS, period: "all" })).toBe(false);
  expect(readSimilarWindowFilters({ ...VALID_FILTERS, period: "all" })?.period).toBe("5y");
  expect(readSimilarWindowFilters({ ...VALID_FILTERS, period: "6m" })?.period).toBe("1y");
  expect(readSimilarWindowFilters({ ...VALID_FILTERS, period: "2y" })?.period).toBe("2y");
  expect(readSimilarWindowFilters({ ...VALID_FILTERS, period: "10y" })).toBeNull();
});

test("similar 창은 생성·복제·공개 모드에 열리고 종목 드롭은 받지 않는다", () => {
  expect(WINDOW_KINDS.similar.link).toBe("sends");
  expect(canCreateWindow("similar")).toBe(true);
  expect(CREATABLE_WINDOW_KINDS).toContain("similar");
  expect(isSymbolDropKind("similar")).toBe(false);

  const simId = windowId("sim-restored");
  const base = structuredClone(DEFAULT_LAYOUT);
  useLayoutStore.setState({
    layout: { ...base, windows: [...base.windows, { id: simId, link: null, kind: "similar" }] },
    canvasArea: null,
  });
  expect(useLayoutStore.getState().openWindow("similar")).not.toBeNull();
  expect(useLayoutStore.getState().duplicateWindow(simId)).not.toBeNull();
});