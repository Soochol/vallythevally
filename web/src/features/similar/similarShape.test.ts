import { expect, test } from "vitest";
import { canCreateWindow, CREATABLE_WINDOW_KINDS, WINDOW_KINDS, windowId } from "../../layout/kinds";
import { isPublicUnavailable, PUBLIC_UNAVAILABLE_KINDS } from "../../public-mode/PublicUnavailable";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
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

test("similar 창은 생성·복제·공개 모드에 열리고 종목 드롭은 받지 않는다", () => {
  expect(WINDOW_KINDS.similar.link).toBe("sends");
  expect(canCreateWindow("similar")).toBe(true);
  expect(CREATABLE_WINDOW_KINDS).toContain("similar");
  expect(isSymbolDropKind("similar")).toBe(false);
  expect(PUBLIC_UNAVAILABLE_KINDS.has("similar")).toBe(false);
  expect(isPublicUnavailable("similar", true)).toBe(false);

  const simId = windowId("sim-restored");
  const base = structuredClone(DEFAULT_LAYOUT);
  useLayoutStore.setState({
    layout: { ...base, windows: [...base.windows, { id: simId, link: null, kind: "similar" }] },
    canvasArea: null,
  });
  expect(useLayoutStore.getState().openWindow("similar")).not.toBeNull();
  expect(useLayoutStore.getState().duplicateWindow(simId)).not.toBeNull();
});
