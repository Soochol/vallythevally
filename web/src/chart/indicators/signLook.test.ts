import { expect, test } from "vitest";
import type { HexColor } from "../../lib/colors";
import { parseChartSettings, type IndicatorConfig } from "../settings";
import { signedTokens, type ThemeTokens, withCandleColors } from "../theme";
import { KINDS } from "./kinds";
import { readSign, signRowsOf, tradeBarRises, withSign } from "./signLook";

const hex = (value: string) => value as HexColor;
const TOKENS = { chartBg: "#000000", up: "#FF0000", down: "#0000FF", candleUp: "#EE0000", candleDown: "#0000EE", ind: {}, palette: {} } as unknown as ThemeTokens;

const volume = (sign?: unknown): IndicatorConfig => ({
  id: "volume",
  spec: { kind: "volume", maPeriod: null },
  panel: "price",
  visible: true,
  style: { colors: ["ind-1"], width: 1, ...(sign === undefined ? {} : { sign: sign as never }) },
});
const reread = (settings: object) => parseChartSettings(JSON.parse(JSON.stringify({ v: 2, style: "candle", scale: "normal", compare: [], panels: [], ...settings })));

test("고른 막대 색과 기준은 저장했다 읽어도 같고, 고르지 않은 저장값에는 아무것도 더하지 않는다", () => {
  expect(reread({ indicators: [volume({ up: hex("#112233"), basis: "change" })] }).indicators[0]!.style.sign).toEqual({ up: "#112233", basis: "change" });
  expect(reread({ indicators: [volume()] }).indicators[0]!.style).not.toHaveProperty("sign");
  expect(reread({ indicators: [] })).not.toHaveProperty("candleColors");
  expect(reread({ indicators: [], candleColors: { down: "#445566", up: 3 } }).candleColors).toEqual({ down: "#445566" });
});

test("모르는 색과 기준은 버리고, 기준은 거래량과 거래대금만 갖는다", () => {
  expect(readSign("volume", { up: "없는 색", down: "#112233", basis: "other" })).toEqual({ down: "#112233" });
  expect(readSign("macd", { basis: "single" })).toBeUndefined();
  expect(withSign({ up: hex("#112233") }, { up: undefined })).toBeUndefined();
});

test("거래량 막대는 기준에 따라 봉의 등락, 직전 봉과의 증감, 한 색으로 나뉜다", () => {
  const before = { t: 1, v: 100, up: true };
  const fewerButUp = { t: 2, v: 50, up: true };
  expect(tradeBarRises(undefined, fewerButUp, before)).toBe(true);
  expect(tradeBarRises({ basis: "change" }, fewerButUp, before)).toBe(false);
  expect(tradeBarRises({ basis: "change" }, { t: 2, v: 100, up: false }, before)).toBe(true);
  expect(tradeBarRises({ basis: "change" }, fewerButUp, undefined)).toBe(true);
  expect(tradeBarRises({ basis: "single" }, { t: 2, v: 50, up: false }, before)).toBe(true);
});

test("고른 쪽만 색이 바뀌고, 캔들 색은 캔들 밖의 상승·하락색을 건드리지 않는다", () => {
  expect(signedTokens(TOKENS, { basis: "single" })).toBe(TOKENS);
  expect(signedTokens(TOKENS, { up: hex("#00FF00") })).toMatchObject({ up: "#00FF00", candleUp: "#00FF00", down: "#0000FF", candleDown: "#0000EE" });
  expect(withCandleColors(TOKENS, { up: hex("#00FF00") })).toMatchObject({ up: "#FF0000", candleUp: "#00FF00", candleDown: "#0000EE" });
  expect(withCandleColors(TOKENS, undefined)).toBe(TOKENS);
});

test("두 방향으로 칠하는 지표만 색 줄이 있고, 이미 고를 수 있는 지표에는 없다", () => {
  expect(signRowsOf(KINDS.volume.defaults).map((row) => row.label)).toEqual(["오른 봉", "내린 봉"]);
  expect(signRowsOf(KINDS.volume.defaults, "change").map((row) => row.label)).toEqual(["늘어난 봉", "줄어든 봉"]);
  expect(signRowsOf(KINDS.volume.defaults, "single").map((row) => row.label)).toEqual(["막대"]);
  expect(signRowsOf(KINDS.rsi.defaults)).toEqual([]);
  expect(signRowsOf(KINDS.quoteRatio.defaults)).toEqual([]);
});
