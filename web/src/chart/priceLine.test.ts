import { expect, test } from "vitest";
import { DEFAULT_PRICE_LINE, readPriceLine, renderedPriceLine } from "./priceLine";
import { parseChartSettings, SAVED_CHART_BASE_SETTINGS } from "./settings";
import type { ThemeTokens } from "./theme";

const TOKENS = { pal: { "pal-yellow-base": "#B29400" } } as unknown as Pick<ThemeTokens, "pal">;

test("저장된 값이 없으면 켜진 회색 실선이고, 고른 값은 저장했다 읽어도 같다", () => {
  const { priceLine: _omit, ...older } = SAVED_CHART_BASE_SETTINGS;
  expect(parseChartSettings(older).priceLine).toEqual({ on: true, color: "pal-gray-5", width: 1, dash: "solid" });
  const priceLine = { on: false, color: "pal-yellow-base", width: 3, dash: "dashed" } as const;
  expect(parseChartSettings({ ...SAVED_CHART_BASE_SETTINGS, priceLine }).priceLine).toEqual(priceLine);
});

test.each([
  ["색 이름", { ...DEFAULT_PRICE_LINE, color: "bar" }],
  ["굵기", { ...DEFAULT_PRICE_LINE, width: 6 }],
  ["모양", { ...DEFAULT_PRICE_LINE, dash: "wavy" }],
  ["켜짐", { ...DEFAULT_PRICE_LINE, on: "true" }],
  ["없음", null],
])("잘못된 %s 값은 읽지 않고 처음 값을 쓰며 다른 설정은 지킨다", (_name, raw) => {
  expect(readPriceLine(raw)).toBeNull();
  expect(parseChartSettings({ ...SAVED_CHART_BASE_SETTINGS, showExtremes: true, priceLine: raw })).toMatchObject({ showExtremes: true, priceLine: DEFAULT_PRICE_LINE });
});

test("끄면 그릴 선이 없고, 색상표 색은 테마 색으로 풀린다", () => {
  expect(renderedPriceLine({ ...DEFAULT_PRICE_LINE, on: false }, TOKENS)).toBeNull();
  expect(renderedPriceLine({ ...DEFAULT_PRICE_LINE, color: "pal-yellow-base" }, TOKENS)?.color).toBe("#B29400");
});
