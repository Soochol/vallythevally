import { expect, test } from "vitest";
import { activeIndexSeries, DEFAULT_INDEX_SERIES, isIndexIntradayView, normalizeIndexIntradayView, normalizeIndexSeries, resolveSeriesStyle } from "./indexSeries";

test("시리즈 목록은 중복과 알 수 없는 값을 거르고 빈 배열은 유지한다", () => {
  expect(normalizeIndexSeries(undefined)).toBeUndefined();
  expect(normalizeIndexSeries([])).toEqual([]);
  expect(normalizeIndexSeries(["kospi", "unknown", "kospi", "kosdaq"])).toEqual(["kospi", "kosdaq"]);
  expect(activeIndexSeries(undefined)).toEqual(DEFAULT_INDEX_SERIES);
  expect(activeIndexSeries([])).toEqual([]);
});

test("보기 설정은 기본값과 같은 항목을 생략 정규화하고 사용자 색·굵기는 유지한다", () => {
  expect(
    normalizeIndexIntradayView({
      span: "regular",
      scale: "symmetric",
      arrangement: "overlay",
      styles: { kospi: { color: "ind-1", width: 2 } },
    }),
  ).toBeUndefined();

  const normalized = normalizeIndexIntradayView({
    span: "extended",
    scale: "symmetric",
    styles: {
      kospi: { color: "ind-8", width: 2 },
      kosdaq: { color: "#FF6B78", width: 4 },
    },
  });
  expect(normalized).toEqual({
    span: "extended",
    styles: {
      kospi: { color: "ind-8" },
      kosdaq: { color: "#FF6B78", width: 4 },
    },
  });
  expect(resolveSeriesStyle("kospi", normalized)).toEqual({ color: "ind-8", width: 2 });
  expect(resolveSeriesStyle("kosdaq", normalized)).toEqual({ color: "#FF6B78", width: 4 });
  expect(resolveSeriesStyle("kospi200", normalized)).toEqual({ color: "ind-2", width: 2 });
});

test("잘못된 색 토큰이나 굵기는 뷰 타입 가드가 거절한다", () => {
  expect(isIndexIntradayView({ styles: { kospi: { color: "ind-12", width: 4 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "ind-13", width: 2 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "ind-24", width: 4 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-red-base", width: 2 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-pink-strong", width: 3 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-gray-1", width: 1 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-gray-10", width: 4 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "#12abEF", width: 1 } } })).toBe(true);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-red-bright" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-gray-0" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "pal-gray-11" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "$pal-red-base" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "ind-0" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "ind-25" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { color: "red" } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { width: 5 } } })).toBe(false);
  expect(isIndexIntradayView({ styles: { kospi: { width: 0 } } })).toBe(false);
});

test("기간과 종목은 처음 값이 아닐 때만 저장한다", () => {
  expect(normalizeIndexIntradayView({ range: "today", stock: false })).toBeUndefined();
  expect(normalizeIndexIntradayView({ range: "fiveDays", stock: true })).toEqual({ range: "fiveDays", stock: true });
  expect(isIndexIntradayView({ range: "month" })).toBe(false);
});
