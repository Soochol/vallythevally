import { afterEach, expect, test, vi } from "vitest";
import { normalizeHex } from "../lib/colors";
import { DEFAULT_DAY_LEVELS } from "./dayLevels";
import { DEFAULT_AVERAGE_LINE, DEFAULT_PRICE_LINE } from "./priceLine";
import { INDICATOR_COLORS, SEMANTIC_COLORS, type IndicatorColor } from "./indicators/kinds";
import {
  addCompare,
  addIndicator,
  applyPeriodSettings,
  barOpacityOf,
  type ChartSettings,
  type IndicatorConfig,
  clampVisibleBars,
  SAVED_CHART_BASE_SETTINGS,
  DEFAULT_MINUTE_VOLUME_STRETCH,
  DEFAULT_SHOW_OHLC_CHANGE,
  DEFAULT_ICHIMOKU_STYLE,
  CODE_DEFAULT_PERIOD_SETTINGS,
  defaultChartSettings,
  defaultPeriodSettings,
  extractPeriodSettings,
  ichimokuStyleOf,
  MAX_INDICATORS_PER_PANEL,
  MERGED_PANEL_MIN_STRETCH,
  mergeIndicatorIntoPanel,
  mergePeriodSettings,
  movePanel,
  overlayHeightOf,
  parseChartPeriodTemplates,
  parseChartSettings,
  parseChartSettingsBundle,
  parsePeriodChartSettings,
  PERIOD_PROFILE_LABEL,
  PERIOD_PROFILES,
  periodProfileOf,
  readSpecShape,
  compareRefusal,
  removeCompare,
  removeIndicator,
  reorderPanel,
  reorderPriceIndicator,
  sameIndicatorStyle,
  samePeriodSettings,
  sanitizeChartSettings,
  serializeChartSettingsBundle,
  setIndicatorAxis,
  takeRightAxis,
  setIndicatorPlacement,
  setPanelStretches,
  splitIndicatorToNewPanel,
  togglePanel,
  shownScale,
  updateIndicator,
  volumeOverlayMargins,
} from "./settings";

afterEach(() => vi.restoreAllMocks());

const ids = () => {
  let n = 0;
  return () => `id-${++n}`;
};

const rsi: ChartSettings = {
  v: 2,
  style: "line",
  scale: "log",
  indicators: [
    { id: "a", spec: { kind: "ma", method: "ema", period: 5 }, panel: "price", visible: false, style: { colors: ["ind-2"], width: 2 } },
    { id: "b", spec: { kind: "rsi", period: 14, signal: null }, panel: "p1", visible: true, style: { colors: ["ind-3"], width: 1 } },
  ],
  compare: ["005930"],
  panels: [{ id: "p1", stretch: 0.3 }],
  visibleBars: 240,
  rightOffset: 6,
  showExtremes: true,
  showLegend: false,
  showOhlcChange: true,
  extremeBasis: "extreme",
  showDaySeparators: true,
  showHorzGrid: false,
  showVertGrid: false,
  regularHoursOnly: true,
  candlesOnTop: true,
  scalePriceOnly: true,
  dayLevels: DEFAULT_DAY_LEVELS,
  priceLine: DEFAULT_PRICE_LINE, averageLine: DEFAULT_AVERAGE_LINE, showOwnTrades: false, showBarCountdown: false,
};

test("맞는 v2 모양은 그대로 읽는다", () => {
  expect(parseChartSettings(rsi)).toEqual(rsi);
});

test("보이는 봉 수와 화면 내 최고·최저가 없는 저장값은 자동·끔으로 읽는다", () => {
  const { visibleBars: _bars, showExtremes: _extremes, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, visibleBars: null, showExtremes: false });
});

test("범례·봉 값 등락률·최고·최저 등락률 기준이 없는 저장값은 보임·끔·현재가 대비로 읽고 나머지는 그대로 둔다", () => {
  const { showLegend: _legend, showOhlcChange: _change, extremeBasis: _basis, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, showLegend: true, showOhlcChange: false, extremeBasis: "last" });
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] };
  expect(parseChartSettings(v1)).toMatchObject({ showLegend: true, showOhlcChange: false, extremeBasis: "last" });
  expect(parseChartSettings({ ...v1, showLegend: false, extremeBasis: "extreme" })).toMatchObject({ showLegend: false, showOhlcChange: false, extremeBasis: "extreme" });
});

test("옛 봉 값 줄 켜짐은 값이 무엇이든 버리고 범례를 보임으로 읽는다", () => {
  const { showLegend: _legend, ...current } = rsi;
  for (const showOhlc of [false, true, "false", 0, null]) {
    const read = parseChartSettings({ ...current, showOhlc });
    expect(read).toEqual({ ...rsi, showLegend: true });
    expect(read).not.toHaveProperty("showOhlc");
  }
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [], showOhlcChange: true, extremeBasis: "extreme" };
  for (const showOhlc of [false, "true"]) {
    const read = parseChartSettings({ ...v1, showOhlc });
    expect(read).toEqual({ ...SAVED_CHART_BASE_SETTINGS, style: "bar", scale: "log", showOhlcChange: true, extremeBasis: "extreme" });
    expect(read).not.toHaveProperty("showOhlc");
  }
});

test("날짜 구분선 켜짐이 없는 저장값은 끔으로 읽고 나머지는 그대로 둔다", () => {
  const { showDaySeparators: _days, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, showDaySeparators: false });
  expect(parseChartSettings({ v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] })).toMatchObject({ showDaySeparators: false });
});

test("가로·세로 격자선 켜짐이 없는 저장값은 켬으로 읽고 나머지는 그대로 둔다", () => {
  const { showHorzGrid: _horz, showVertGrid: _vert, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, showHorzGrid: true, showVertGrid: true });
  expect(parseChartSettings({ v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] })).toMatchObject({ showHorzGrid: true, showVertGrid: true });
});

test("정규장만 보기 켜짐이 없는 저장값은 끔으로 읽고 v1의 유효한 불리언은 유지한다", () => {
  const { regularHoursOnly: _regular, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, regularHoursOnly: false });
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] };
  expect(parseChartSettings(v1)).toMatchObject({ regularHoursOnly: false });
  expect(parseChartSettings({ ...v1, regularHoursOnly: true })).toMatchObject({ regularHoursOnly: true });
});

test("캔들을 지표 위에·가격만 축에 맞춤이 없는 저장값은 끔으로 읽고 v1의 유효한 불리언은 유지한다", () => {
  const { candlesOnTop: _top, scalePriceOnly: _scale, ...older } = rsi;
  expect(parseChartSettings(older)).toEqual({ ...rsi, candlesOnTop: false, scalePriceOnly: false });
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] };
  expect(parseChartSettings(v1)).toMatchObject({ candlesOnTop: false, scalePriceOnly: false });
  expect(parseChartSettings({ ...v1, candlesOnTop: true, scalePriceOnly: true })).toMatchObject({ candlesOnTop: true, scalePriceOnly: true });
});

test("자동 봉 수와 경계의 봉 수는 그대로 읽는다", () => {
  expect(parseChartSettings({ ...rsi, visibleBars: null }).visibleBars).toBeNull();
  expect(parseChartSettings({ ...rsi, visibleBars: 10 }).visibleBars).toBe(10);
  expect(parseChartSettings({ ...rsi, visibleBars: 2000 }).visibleBars).toBe(2000);
});

test("직접 넣은 봉 수는 정수로 반올림해 10~2000 안으로 맞추고, 숫자가 아니면 받지 않는다", () => {
  expect(clampVisibleBars(150.4)).toBe(150);
  expect(clampVisibleBars(3)).toBe(10);
  expect(clampVisibleBars(99999)).toBe(2000);
  expect(clampVisibleBars(Number.NaN)).toBeNull();
});

test("v1은 읽을 때 기본 거래량 지표를 넣은 v2로 바꾼다", () => {
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: ["000660"], panels: [] };
  expect(parseChartSettings(v1)).toEqual({ ...SAVED_CHART_BASE_SETTINGS, style: "bar", scale: "log", compare: ["000660"] });
});

test("거래대금은 어느 기본 설정에도 없고 옛 저장값을 읽어도 생기지 않는다", () => {
  const defaults = [SAVED_CHART_BASE_SETTINGS, ...PERIOD_PROFILES.map((profile) => CODE_DEFAULT_PERIOD_SETTINGS[profile])];
  for (const settings of [...defaults, parseChartSettings(rsi), parseChartSettings({ v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] })]) {
    expect(settings.indicators.some((item) => item.spec.kind === "tradedValue")).toBe(false);
  }
});

test.each([20, null])("넣어 둔 거래대금(이동평균 %s)은 저장값에서 그대로 다시 읽는다", (maPeriod) => {
  const traded = { id: "traded", spec: { kind: "tradedValue", maPeriod }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1, barOpacity: 0.6, overlayHeight: 0.35 } };
  const saved = { ...rsi, indicators: [...rsi.indicators, traded] };
  expect(parseChartSettings(JSON.parse(JSON.stringify(saved))).indicators).toContainEqual(traded);
});

test("새 차트에는 거래량(MA 20) 패널과 가격 패널 이동평균선 5·20·60·120이 기본 포함된다", () => {
  expect(SAVED_CHART_BASE_SETTINGS.indicators).toEqual([
    {
      id: "01900000-0000-7000-8000-00000000a001",
      spec: { kind: "volume", maPeriod: 20 },
      panel: "01900000-0000-7000-8000-00000000b001",
      visible: true,
      style: { colors: ["ind-1"], width: 1 },
    },
    {
      id: "01900000-0000-7000-8000-00000000a002",
      spec: { kind: "ma", method: "sma", period: 5 },
      panel: "price",
      visible: true,
      style: { colors: ["ind-1"], width: 1 },
    },
    {
      id: "01900000-0000-7000-8000-00000000a003",
      spec: { kind: "ma", method: "sma", period: 20 },
      panel: "price",
      visible: true,
      style: { colors: ["ind-2"], width: 1 },
    },
    {
      id: "01900000-0000-7000-8000-00000000a004",
      spec: { kind: "ma", method: "sma", period: 60 },
      panel: "price",
      visible: true,
      style: { colors: ["ind-3"], width: 1 },
    },
    {
      id: "01900000-0000-7000-8000-00000000a005",
      spec: { kind: "ma", method: "sma", period: 120 },
      panel: "price",
      visible: true,
      style: { colors: ["ind-4"], width: 1 },
    },
  ]);
  expect(SAVED_CHART_BASE_SETTINGS.panels).toEqual([{ id: "01900000-0000-7000-8000-00000000b001", stretch: 0.25 }]);
});

const lines = (profile: "minute" | "D") => CODE_DEFAULT_PERIOD_SETTINGS[profile].indicators.map((item) =>
  [item.spec.kind, item.spec.kind === "ma" ? item.spec.period : null, item.style.colors[0], item.style.width]);

test("코드 기본값은 분봉과 일봉이 다르고 주·월·분기·연봉은 일봉과 같다", () => {
  expect(lines("minute")).toEqual([["volume", null, "ind-1", 1], ["ma", 5, "pal-pink-base", 1], ["ma", 20, "pal-orange-soft", 1], ["ma", 60, "pal-green-base", 1], ["ma", 120, "pal-gray-1", 1]]);
  expect(lines("D")).toEqual([["volume", null, "ind-1", 1], ["ma", 5, "pal-pink-base", 1], ["ma", 10, "pal-blue-base", 1], ["ma", 20, "pal-orange-soft", 1], ["ma", 60, "pal-green-base", 1], ["ma", 120, "pal-gray-1", 1]]);
  expect(CODE_DEFAULT_PERIOD_SETTINGS.minute.indicators[0]).toMatchObject({ spec: { maPeriod: null }, style: { barOpacity: 0.85 } });
  expect(CODE_DEFAULT_PERIOD_SETTINGS.D.indicators[0]).toMatchObject({ spec: { maPeriod: null }, style: { barOpacity: 0.7, overlayHeight: 0.2 } });
  expect(CODE_DEFAULT_PERIOD_SETTINGS.minute.panels[0]!.stretch).toBe(DEFAULT_MINUTE_VOLUME_STRETCH);
  expect(DEFAULT_MINUTE_VOLUME_STRETCH).toBe(0.5514765246463142);
  expect(CODE_DEFAULT_PERIOD_SETTINGS.D.panels[0]!.stretch).toBe(0.25);
  for (const profile of PERIOD_PROFILES) {
    const settings = CODE_DEFAULT_PERIOD_SETTINGS[profile];
    expect(parsePeriodChartSettings(settings)).toEqual(settings);
    expect(new Set(settings.indicators.map((item) => item.id)).size).toBe(settings.indicators.length);
    expect(settings).toMatchObject({ style: "candle", scale: "normal", visibleBars: null, showExtremes: true, extremeBasis: "extreme", showDaySeparators: true, showHorzGrid: true, showVertGrid: false, priceLine: { on: false }, scalePriceOnly: true, regularHoursOnly: false });
    if (profile !== "minute") expect(settings).toEqual(CODE_DEFAULT_PERIOD_SETTINGS.D);
  }
});

test("기본 설정은 사용자 기본값이 있으면 그것, 없으면 주기별 코드 기본값이고 비교 종목은 비우고 등락률 표시는 켠다", () => {
  const mine = { ...CODE_DEFAULT_PERIOD_SETTINGS.minute, style: "line" as const };
  expect(defaultPeriodSettings("minute", { minute: mine })).toBe(mine);
  expect(defaultPeriodSettings("D", { minute: mine })).toBe(CODE_DEFAULT_PERIOD_SETTINGS.D);
  expect(defaultChartSettings("5m", { minute: mine })).toEqual({ ...mine, v: 2, compare: [], showOhlcChange: true });
  const weekly = defaultChartSettings("W");
  expect(weekly).toEqual({ ...CODE_DEFAULT_PERIOD_SETTINGS.D, v: 2, compare: [], showOhlcChange: true });
  expect(weekly.indicators).not.toBe(CODE_DEFAULT_PERIOD_SETTINGS.D.indicators);
});

test("옛 바탕값과 주기별 기본값은 같은 지표에 같은 id를 쓴다", () => {
  const identity = (item: IndicatorConfig) => (item.spec.kind === "ma" ? `ma-${item.spec.period}` : item.spec.kind);
  const ids = new Map<string, Set<string>>();
  for (const settings of [SAVED_CHART_BASE_SETTINGS, ...PERIOD_PROFILES.map((profile) => CODE_DEFAULT_PERIOD_SETTINGS[profile])]) {
    for (const item of settings.indicators) ids.set(identity(item), (ids.get(identity(item)) ?? new Set()).add(item.id));
  }
  expect([...ids.keys()].sort()).toEqual(["ma-10", "ma-120", "ma-20", "ma-5", "ma-60", "volume"]);
  expect([...ids.values()].map((set) => set.size)).toEqual([1, 1, 1, 1, 1, 1]);
});

test("새 차트의 등락률 표시는 이름 붙인 기본값이다", () => {
  expect(defaultChartSettings("D").showOhlcChange).toBe(DEFAULT_SHOW_OHLC_CHANGE);
});

test.each(["5m", "D"] as const)("깨진 저장 설정은 두 읽기 경로 모두 %s 코드 기본값으로 연다", (period) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const broken = { ...SAVED_CHART_BASE_SETTINGS, style: "heikin" };
  expect(parseChartSettings(broken, period)).toEqual(defaultChartSettings(period));
  expect(parseChartSettingsBundle(broken, period).chartSettings).toEqual(defaultChartSettings(period));
});

test("이미 저장된 v2 설정은 덮어쓰지 않는다", () => {
  const existingUser: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [{ id: "u-vol", spec: { kind: "volume", maPeriod: null }, panel: "u-pane", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [{ id: "u-pane", stretch: 0.25 }],
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(existingUser)))).toEqual(existingUser);
  expect(parseChartSettingsBundle(JSON.parse(JSON.stringify(existingUser)), "D").chartSettings).toEqual(existingUser);
});

test("모르는 키는 버린다", () => {
  const raw = { ...rsi, later: 3, indicators: rsi.indicators.map((i) => ({ ...i, extra: 1, spec: { ...i.spec, extra: 2 } })) };
  expect(parseChartSettings(raw)).toEqual(rsi);
});

test("값의 뜻은 읽을 때 보지 않는다(엔진이 거절하면 설정 오류로 남긴다)", () => {
  const bad = { ...rsi, indicators: [{ ...rsi.indicators[0]!, spec: { kind: "ma", method: "sma", period: 0 } }, rsi.indicators[1]] };
  expect(parseChartSettings(bad).indicators[0]!.spec).toEqual({ kind: "ma", method: "sma", period: 0 });
});

const ind = (over: object) => ({ ...rsi, indicators: [{ ...rsi.indicators[0]!, ...over }, rsi.indicators[1]] });

test.each([
  ["null", null],
  ["문자열", "candle"],
  ["다른 버전", { ...rsi, v: 3 }],
  ["모르는 봉 모양", { ...rsi, style: "heikin" }],
  ["모르는 축", { ...rsi, scale: "pct" }],
  ["비교 종목이 문자열 배열이 아님", { ...rsi, compare: [5930] }],
  ["비교 종목 4개", { ...rsi, compare: ["005930", "000660", "035420", "IDX:001"] }],
  ["같은 비교 종목 둘", { ...rsi, compare: ["000660", "000660"] }],
  ["빠진 키", { v: 2, style: "candle", scale: "normal" }],
  ["봉 수 9", { ...rsi, visibleBars: 9 }],
  ["봉 수 2001", { ...rsi, visibleBars: 2001 }],
  ["소수 봉 수", { ...rsi, visibleBars: 120.5 }],
  ["문자열 봉 수", { ...rsi, visibleBars: "120" }],
  ["켜짐이 문자열", { ...rsi, showExtremes: "true" }],
  ["범례 켜짐이 문자열", { ...rsi, showLegend: "false" }],
  ["범례 켜짐이 null", { ...rsi, showLegend: null }],
  ["봉 값 등락률 켜짐이 숫자", { ...rsi, showOhlcChange: 1 }],
  ["모르는 최고·최저 등락률 기준", { ...rsi, extremeBasis: "high" }],
  ["날짜 구분선 켜짐이 문자열", { ...rsi, showDaySeparators: "true" }],
  ["가로 격자선 켜짐이 문자열", { ...rsi, showHorzGrid: "true" }],
  ["세로 격자선 켜짐이 숫자", { ...rsi, showVertGrid: 0 }],
  ["정규장만 보기 켜짐이 문자열", { ...rsi, regularHoursOnly: "true" }],
  ["정규장만 보기 켜짐이 숫자", { ...rsi, regularHoursOnly: 1 }],
  ["정규장만 보기 켜짐이 null", { ...rsi, regularHoursOnly: null }],
  ["캔들을 지표 위에 켜짐이 문자열", { ...rsi, candlesOnTop: "true" }],
  ["캔들을 지표 위에 켜짐이 숫자", { ...rsi, candlesOnTop: 1 }],
  ["캔들을 지표 위에 켜짐이 null", { ...rsi, candlesOnTop: null }],
  ["가격만 축에 맞춤 켜짐이 문자열", { ...rsi, scalePriceOnly: "true" }],
  ["가격만 축에 맞춤 켜짐이 숫자", { ...rsi, scalePriceOnly: 1 }],
  ["가격만 축에 맞춤 켜짐이 null", { ...rsi, scalePriceOnly: null }],
  ["최고·최저 등락률 기준이 null", { ...rsi, extremeBasis: null }],
  ["v1인데 범례 켜짐이 문자열", { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], showLegend: "true" }],
  ["v1인데 봉 수가 틀림", { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 0 }],
  ["v1인데 지표가 있음", { v: 1, style: "candle", scale: "normal", indicators: [rsi.indicators[0]], compare: [], panels: [] }],
  ["모르는 지표 종류", ind({ spec: { kind: "wma", period: 5 } })],
  ["지표 설정 필드가 빠짐", ind({ spec: { kind: "ma", period: 5 } })],
  ["색 목록이 배열이 아님", ind({ style: { colors: "ind-1", width: 1 } })],
  ["굵기 6", ind({ style: { colors: ["ind-1"], width: 6 } })],
  ["막대 불투명도 0.09", ind({ style: { colors: ["ind-1"], width: 1, barOpacity: 0.09 } })],
  ["막대 불투명도 1.01", ind({ style: { colors: ["ind-1"], width: 1, barOpacity: 1.01 } })],
  ["막대 불투명도가 문자열", ind({ style: { colors: ["ind-1"], width: 1, barOpacity: "0.5" } })],
  ["막대 불투명도가 null", ind({ style: { colors: ["ind-1"], width: 1, barOpacity: null } })],
  ["겹치기 높이 0.09", ind({ style: { colors: ["ind-1"], width: 1, overlayHeight: 0.09 } })],
  ["겹치기 높이 0.51", ind({ style: { colors: ["ind-1"], width: 1, overlayHeight: 0.51 } })],
  ["겹치기 높이가 문자열", ind({ style: { colors: ["ind-1"], width: 1, overlayHeight: "0.2" } })],
  ["겹치기 높이가 null", ind({ style: { colors: ["ind-1"], width: 1, overlayHeight: null } })],
  ["가격 지표가 지표 패널에", ind({ panel: "p1" })],
  ["지표 패널 지표가 가격 패널에", { ...rsi, indicators: [rsi.indicators[0], { ...rsi.indicators[1]!, panel: "price" }] }],
  ["지표 없는 패널", { ...rsi, panels: [...rsi.panels, { id: "p2", stretch: 1 }] }],
  ["없는 패널을 가리킴", { ...rsi, panels: [{ id: "p9", stretch: 1 }] }],
  ["잘못된 축 지정", { ...rsi, indicators: [rsi.indicators[0], { ...rsi.indicators[1]!, axis: "center" }] }],
  ["빈 패널이 남음", { ...rsi, indicators: [...rsi.indicators, { ...rsi.indicators[1]!, id: "c" }], panels: [...rsi.panels, { id: "p2", stretch: 1 }] }],
  ["같은 지표 id 둘", { ...rsi, indicators: [rsi.indicators[0], { ...rsi.indicators[0]!, spec: { kind: "ma", method: "sma", period: 9 } }, rsi.indicators[1]] }],
  ["높이 비율이 문자열", { ...rsi, panels: [{ id: "p1", stretch: "0.3" }] }],
])("모양이 틀리면(%s) 기본 설정으로 열고 콘솔에 남긴다", (_, raw) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseChartSettings(raw)).toEqual(defaultChartSettings("D"));
  expect(warn).toHaveBeenCalledOnce();
});

const volume = (panel: string, style: Partial<IndicatorConfig["style"]> = {}): IndicatorConfig => ({ id: "v", spec: { kind: "volume", maPeriod: 20 }, panel, visible: true, style: { colors: ["ind-1"], width: 1, ...style } });
const withVolume = (panel: string, panels = rsi.panels, style: Partial<IndicatorConfig["style"]> = {}): ChartSettings => ({ ...rsi, indicators: [volume(panel, style), ...rsi.indicators], panels });

test("막대 불투명도가 없는 옛 설정은 다른 값을 그대로 읽고 0.38로 그린다", () => {
  const old = withVolume("p0", [{ id: "p0", stretch: 0.25 }, ...rsi.panels]);
  const read = parseChartSettings(old);
  expect(read).toEqual(old);
  expect(read.indicators[0]!.style).not.toHaveProperty("barOpacity");
  expect(barOpacityOf(read.indicators[0]!.style)).toBe(0.38);
  expect(barOpacityOf(SAVED_CHART_BASE_SETTINGS.indicators[0]!.style)).toBe(0.38);
});

test.each([0.1, 0.8, 1])("막대 불투명도 %s는 그대로 읽는다", (barOpacity) => {
  const saved = withVolume("p0", [{ id: "p0", stretch: 0.25 }, ...rsi.panels], { barOpacity });
  expect(parseChartSettings(saved)).toEqual(saved);
  expect(barOpacityOf(parseChartSettings(saved).indicators[0]!.style)).toBe(barOpacity);
});

test("겹치기 높이가 없는 옛 설정은 0.2 기본값과 여백 0.8로 읽는다", () => {
  const old = withVolume("price");
  const read = parseChartSettings(old);
  expect(read).toEqual(old);
  expect(read.indicators[0]!.style).not.toHaveProperty("overlayHeight");
  expect(overlayHeightOf(read.indicators[0]!.style)).toBe(0.2);
  expect(volumeOverlayMargins(read.indicators[0]!.style)).toEqual({ top: 0.8, bottom: 0 });
});

test.each([
  [0.1, { top: 0.9, bottom: 0 }],
  [0.35, { top: 0.65, bottom: 0 }],
  [0.5, { top: 0.5, bottom: 0 }],
] as const)("겹치기 높이 %s는 그대로 읽고 축 여백을 계산한다", (overlayHeight, expectedMargins) => {
  const saved = withVolume("price", rsi.panels, { overlayHeight });
  const read = parseChartSettings(saved);
  expect(read).toEqual(saved);
  expect(overlayHeightOf(read.indicators[0]!.style)).toBe(overlayHeight);
  expect(volumeOverlayMargins(read.indicators[0]!.style)).toEqual(expectedMargins);
});

test("가격 패널에 겹친 거래량은 패널 없이 읽는다", () => {
  const over = withVolume("price");
  expect(parseChartSettings(over)).toEqual(over);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseChartSettings({ ...over, panels: [{ id: "p0", stretch: 0.25 }, ...rsi.panels] })).toEqual(defaultChartSettings("D"));
  expect(warn).toHaveBeenCalledOnce();
});

test("거래량을 겹치면 그 패널만 빼고, 되돌리면 맨 앞에 기본 높이 패널을 더한다", () => {
  const separate = withVolume("p0", [{ id: "p0", stretch: 0.4 }, { id: "p1", stretch: 0.3, collapsed: true }]);
  const over = setIndicatorPlacement(separate, "v", "price");
  expect(over.panels).toEqual([{ id: "p1", stretch: 0.3, collapsed: true }]);
  expect(over.indicators.map((i) => [i.id, i.panel])).toEqual([["v", "price"], ["a", "price"], ["b", "p1"]]);
  expect(parseChartSettings(over)).toEqual(over);
  const back = setIndicatorPlacement(over, "v", "panel");
  expect(back.panels.map((p) => p.stretch)).toEqual([0.25, 0.3]);
  expect(back.panels[1]).toEqual({ id: "p1", stretch: 0.3, collapsed: true });
  expect(back.indicators[0]).toMatchObject({ id: "v", panel: back.panels[0]!.id });
  expect(parseChartSettings(back)).toEqual(back);
  expect(setIndicatorPlacement(over, "v", "panel", { id: "p0", stretch: 0.4 }, 1)).toEqual(withVolume("p0", [{ id: "p1", stretch: 0.3, collapsed: true }, { id: "p0", stretch: 0.4 }]));
  expect(setIndicatorPlacement(over, "v", "price")).toBe(over);
  expect(setIndicatorPlacement(separate, "v", "panel")).toBe(separate);
});

test("거래량이 아닌 지표의 자리는 바꾸지 않는다", () => {
  expect(setIndicatorPlacement(rsi, "a", "panel")).toBe(rsi);
  expect(setIndicatorPlacement(rsi, "b", "price")).toBe(rsi);
  expect(setIndicatorPlacement(rsi, "nope", "price")).toBe(rsi);
});

test("거래량은 고른 자리에 더하고, 다른 지표는 고른 자리와 상관없이 제 자리에 더한다", () => {
  const style = { colors: ["ind-1" as const], width: 1 as const, barOpacity: 0.6 };
  const over = addIndicator(rsi, { kind: "volume", maPeriod: null }, style, ids(), "price");
  expect(over.settings.panels).toEqual(rsi.panels);
  expect(over.settings.indicators.at(-1)).toMatchObject({ panel: "price", style });
  expect(parseChartSettings(over.settings)).toEqual(over.settings);
  const separate = addIndicator(rsi, { kind: "volume", maPeriod: null }, style, ids(), "panel");
  expect(separate.settings.panels.at(-1)).toEqual({ id: "id-2", stretch: 0.25 });
  const ma = addIndicator(rsi, { kind: "ma", method: "sma", period: 5 }, style, ids(), "panel");
  expect(ma.settings.panels).toEqual(rsi.panels);
  expect(ma.settings.indicators.at(-1)!.panel).toBe("price");
  const macd = addIndicator(rsi, { kind: "macd", fast: 12, slow: 26, signal: 9 }, style, ids(), "price");
  expect(macd.settings.indicators.at(-1)!.panel).toBe("id-2");
});

test("가격 패널 지표는 패널을 만들지 않고, 지표 패널 지표는 맨 아래에 패널 하나를 붙인다", () => {
  const make = ids();
  const style = { colors: ["ind-1" as const], width: 1 as const };
  const withMa = addIndicator(SAVED_CHART_BASE_SETTINGS, { kind: "ma", method: "sma", period: 20 }, style, make);
  expect(withMa.settings.panels).toEqual(SAVED_CHART_BASE_SETTINGS.panels);
  expect(withMa.settings.indicators.at(-1)).toMatchObject({ id: withMa.id, panel: "price", visible: true });
  const withMacd = addIndicator(withMa.settings, { kind: "macd", fast: 12, slow: 26, signal: 9 }, style, make);
  expect(withMacd.settings.indicators.at(-1)!.panel).toBe(withMacd.settings.panels.at(-1)!.id);
  expect(parseChartSettings(withMacd.settings)).toEqual(withMacd.settings);
});

test("지표 패널 지표를 지우면 그 패널도 지운다", () => {
  const next = removeIndicator(rsi, "b");
  expect(next.panels).toEqual([]);
  expect(next.indicators.map((i) => i.id)).toEqual(["a"]);
  expect(parseChartSettings(next)).toEqual(next);
  expect(removeIndicator(rsi, "nope")).toBe(rsi);
});

test("편집은 같은 종류 안에서만 하고, 바뀐 것이 없으면 같은 객체를 돌려준다", () => {
  expect(updateIndicator(rsi, "b", { spec: { kind: "rsi", period: 9, signal: 3 } }).indicators[1]!.spec).toEqual({ kind: "rsi", period: 9, signal: 3 });
  expect(updateIndicator(rsi, "b", { spec: { kind: "macd", fast: 1, slow: 2, signal: 3 } })).toBe(rsi);
  expect(updateIndicator(rsi, "a", { visible: true }).indicators[0]!.visible).toBe(true);
});

test("패널 순서와 높이 비율", () => {
  const two: ChartSettings = {
    ...rsi,
    indicators: [...rsi.indicators, { ...rsi.indicators[1]!, id: "c", panel: "p2" }],
    panels: [...rsi.panels, { id: "p2", stretch: 0.5 }],
  };
  expect(movePanel(two, "p2", -1).panels.map((p) => p.id)).toEqual(["p2", "p1"]);
  expect(movePanel(two, "p2", 1)).toBe(two);
  expect(setPanelStretches(two, [0.4, 0.6]).panels.map((p) => p.stretch)).toEqual([0.4, 0.6]);
  expect(setPanelStretches(two, [0.3, 0.5])).toBe(two);
  expect(setPanelStretches(two, [0.3])).toBe(two);
});

test("% 축은 저장할 수 있고, v2 그대로 읽는다", () => {
  const pct = { ...rsi, scale: "percent" };
  expect(parseChartSettings(pct)).toEqual(pct);
});

test("비교 종목이 있으면 저장된 축과 상관없이 %로 그리고, 모두 지우면 저장된 축으로 돌아간다", () => {
  expect(shownScale({ scale: "log", compare: ["000660"] })).toBe("percent");
  expect(shownScale({ scale: "log", compare: [] })).toBe("log");
  expect(shownScale({ scale: "percent", compare: [] })).toBe("percent");
  expect(removeCompare({ ...rsi, compare: ["000660"] }, "000660")).toMatchObject({ scale: "log", compare: [] });
});

test("비교 종목은 3개까지, 서로 다르게, 주 종목이 아닌 것만 더한다", () => {
  const one = addCompare({ ...rsi, compare: [] }, "000660", "005930");
  expect(one.compare).toEqual(["000660"]);
  const three = addCompare(addCompare(one, "035420", "005930"), "IDX:001", "005930");
  expect(three.compare).toEqual(["000660", "035420", "IDX:001"]);
  expect(parseChartSettings(three)).toEqual(three);
  expect(compareRefusal(three, "051910", "005930")).toBe("full");
  expect(addCompare(three, "051910", "005930")).toBe(three);
  expect(compareRefusal(one, "000660", "005930")).toBe("dup");
  expect(addCompare(one, "000660", "005930")).toBe(one);
  expect(compareRefusal(one, "005930", "005930")).toBe("main");
  expect(compareRefusal(one, "035420", "005930")).toBeNull();
});

test("비교 종목을 빼면 나머지 순서를 지키고, 없는 종목이면 같은 객체를 돌려준다", () => {
  const s = { ...rsi, compare: ["000660", "035420", "IDX:001"] };
  expect(removeCompare(s, "035420").compare).toEqual(["000660", "IDX:001"]);
  expect(removeCompare(s, "051910")).toBe(s);
});

test("사용자 지정 선 색과 굵기 5는 저장한 차트 설정에서 손실 없이 복원한다", () => {
  const raw = { ...SAVED_CHART_BASE_SETTINGS, panels: [], indicators: [{ id: "custom", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["#8B5CF6"], width: 5 } }] };
  expect(parseChartSettings(JSON.parse(JSON.stringify(raw)))).toEqual(raw);
});

test("기존 ind-1~12, 새 ind-13~24, 의미 토큰 up·down, 커스텀 HEX 색은 그대로 복원하고 모르는 색 항목은 그 슬롯만 기본값으로 복구한다", () => {
  const colors: readonly IndicatorColor[] = [...INDICATOR_COLORS, ...SEMANTIC_COLORS, normalizeHex("#4D8EFF")!];
  const saved: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    panels: [],
    indicators: colors.map((color, i) => ({
      id: `ma-${i + 1}`,
      spec: { kind: "ma", method: "sma", period: 5 + i },
      panel: "price",
      visible: true,
      style: { colors: [color], width: 1 },
    })),
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(saved)))).toEqual(saved);

  const recoveredZero = parseChartSettings(ind({ style: { colors: ["ind-0"], width: 1 } }));
  expect(recoveredZero.indicators[0]!.style.colors).toEqual(["ind-1"]);
  const recovered = parseChartSettings(ind({ style: { colors: ["ind-25"], width: 1 } }));
  expect(recovered.indicators).toHaveLength(2);
  expect(recovered.indicators[0]!.style.colors).toEqual(["ind-1"]);
  const recoveredShortHex = parseChartSettings(ind({ style: { colors: ["#fff"], width: 1 } }));
  expect(recoveredShortHex.indicators[0]!.style.colors).toEqual(["ind-1"]);
});

test("패널 접힘은 저장한 높이와 지표 표시를 보존하고 과거 설정도 읽는다", () => {
  const original = { ...SAVED_CHART_BASE_SETTINGS, panels: [{ ...SAVED_CHART_BASE_SETTINGS.panels[0]!, stretch: 0.4 }] };
  const panel = original.panels[0]!;
  const collapsed = togglePanel(original, panel.id);
  expect(collapsed.panels[0]).toEqual({ ...panel, collapsed: true });
  expect(collapsed.indicators).toBe(original.indicators);
  expect(parseChartSettings(JSON.parse(JSON.stringify(collapsed)))).toEqual(collapsed);
  expect(togglePanel(collapsed, panel.id).panels[0]).toEqual({ ...panel, collapsed: false });
  expect(parseChartSettings(original)).toEqual(original);
});

test("음수·0 패널 높이를 읽으면 해당 높이만 기본 비율로 복구한다", () => {
  for (const stretch of [-0.1, 0]) {
    const original = { ...rsi, panels: rsi.panels.map((panel, i) => i === 0 ? { ...panel, stretch, collapsed: true } : panel) };
    const restored = parseChartSettings(original);
    expect(restored).toEqual({ ...original, panels: original.panels.map((panel, i) => i === 0 ? { ...panel, stretch: 0.25 } : panel) });
    expect(restored.indicators).toEqual(rsi.indicators);
  }
});

test("작은 양수 패널 비율도 저장 과정에서 0으로 반올림하지 않는다", () => {
  const settings = setPanelStretches(SAVED_CHART_BASE_SETTINGS, [0.0001]);
  expect(settings.panels[0]?.stretch).toBe(0.0001);
  expect(parseChartSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
});

test("총잔량 설정을 저장했다가 그대로 읽고 없앤 단위나 모르는 단위는 잔량으로, 호가비 값이 없는 저장분은 켜짐으로 읽는다", () => {
  const settings: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [{ id: "totals", spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: false }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [{ id: "quotes", stretch: 0.25 }],
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  const split = { kind: "quoteTotals", view: "split", showAsk: false, showBid: true, unit: "won", showRatio: true } as const;
  expect(readSpecShape(JSON.parse(JSON.stringify(split)))).toEqual(split);
  expect(readSpecShape({ kind: "quoteTotals", view: "unknown" })).toMatchObject({ view: "net", showAsk: true, showBid: true });
  expect(readSpecShape({ kind: "quoteTotals" })).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
  expect(readSpecShape({ kind: "quoteTotals", unit: "unknown" })).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
  expect(readSpecShape({ kind: "quoteTotals", unit: "won" })).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true });
  expect(readSpecShape({ kind: "quoteTotals", unit: "density" })).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
  expect(readSpecShape({ kind: "quoteTotals", unit: "turnover" })).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });

  const ratioSettings: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [{ id: "ratio", spec: { kind: "quoteRatio", view: "area" }, panel: "quotes", visible: true, style: { colors: ["down", "up"], width: 2 } }],
    panels: [{ id: "quotes", stretch: 0.25 }],
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(ratioSettings)))).toEqual(ratioSettings);
  expect(readSpecShape({ kind: "quoteRatio", view: "area" })).toEqual({ kind: "quoteRatio", view: "area" });
});

test("히트맵 설정을 저장했다가 그대로 읽고 구버전 spec 색은 style.colors로 옮기며 틀린 값은 거절한다", () => {
  const spec = { kind: "quoteDepth" as const, source: "peak" as const, topLevels: 3, maxOpacity: 0.45, aboveBars: true };
  const raw = { ...SAVED_CHART_BASE_SETTINGS, indicators: [{ id: "heat", spec, panel: "price" as const, visible: true, style: { colors: ["#4FC7B8" as const, "ind-3" as const], width: 1 as const } }], panels: [] };
  expect(parseChartSettings(JSON.parse(JSON.stringify(raw)))).toEqual(raw);
  expect(readSpecShape(spec)).toEqual(spec);
  expect(readSpecShape({ ...spec, topLevels: null })).toEqual({ ...spec, topLevels: null });

  const legacyRaw = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [{ id: "heat", spec: { ...spec, askColor: "#4FC7B8", bidColor: null }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [],
  };
  expect(parseChartSettings(legacyRaw).indicators[0]).toEqual({
    id: "heat",
    spec,
    panel: "price",
    visible: true,
    style: { colors: ["#4FC7B8", "up"], width: 1 },
  });

  const legacyInvalidColor = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [{ id: "heat", spec: { ...spec, askColor: "red", bidColor: "ind-4" }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [],
  };
  expect(parseChartSettings(legacyInvalidColor).indicators[0]!.style.colors).toEqual(["down", "ind-4"]);

  const wrong: Record<string, unknown>[] = [
    { source: "mean" }, { topLevels: 0 }, { topLevels: 6 }, { topLevels: 1.5 }, { maxOpacity: 0.19 }, { maxOpacity: 1.01 }, { maxOpacity: "0.5" },
    { aboveBars: "true" },
  ];
  for (const patch of wrong) expect(readSpecShape({ ...spec, ...patch }), JSON.stringify(patch)).toBeNull();
  const withContrast = { ...spec, dynamicContrast: false };
  expect(readSpecShape(withContrast)).toEqual(withContrast);
  expect(readSpecShape({ ...spec, showSpoof: true, showIceberg: true, microLabelMode: "verbose", dynamicContrast: false })).toEqual(withContrast);
  expect(readSpecShape({ ...spec, showSpoof: "true", showIceberg: 1, microLabelMode: "full" })).toEqual(spec);
  expect(
    parseChartSettings({
      ...raw,
      indicators: [{ id: "heat", spec: { ...spec, showSpoof: true, showIceberg: false, microLabelMode: "verbose" }, panel: "price", visible: true, style: { colors: ["#4FC7B8", "ind-3"], width: 1 } }],
    }).indicators[0]!.spec,
  ).toEqual(spec);
  expect(readSpecShape({ ...spec, dynamicContrast: "false" })).toBeNull();
});

test("계층별 CVD와 수급 지표 설정을 저장했다가 읽고 옛 프로그램 수급 모양도 호환하며 잘못된 값은 거절한다", () => {
  const cvd = { kind: "tickCvd", showWhale: true, showLarge: true, showMid: false, showRetail: true } as const;
  const prog = { kind: "programFlow", view: "area", displayMode: "both", aggregation: "cumulative", unit: "eok", showShare: true } as const;
  const foreign = { kind: "foreignFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" } as const;
  const inst = { kind: "institutionFlow", view: "area", displayMode: "line", aggregation: "cumulative", unit: "shares" } as const;
  const settings: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      { id: "cvd", spec: cvd, panel: "p-cvd", visible: true, style: { colors: ["ind-1", "ind-2", "ind-3"], width: 1 } },
      { id: "prog", spec: prog, panel: "p-prog", visible: true, style: { colors: ["ind-4", "ind-5"], width: 2, barOpacity: 0.72 } },
      { id: "foreign", spec: foreign, panel: "p-flow", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "inst", spec: inst, panel: "p-flow", visible: true, style: { colors: ["ind-2"], width: 2 } },
    ],
    panels: [{ id: "p-cvd", stretch: 0.25 }, { id: "p-prog", stretch: 0.25 }, { id: "p-flow", stretch: 0.34 }],
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  expect(readSpecShape({ kind: "programFlow", showShare: false })).toEqual({
    kind: "programFlow",
    view: "area",
    displayMode: "line",
    aggregation: "cumulative",
    unit: "eok",
    showShare: false,
  });
  expect(readSpecShape({ kind: "programFlow", showShare: true })).toEqual({
    kind: "programFlow",
    view: "area",
    displayMode: "line",
    aggregation: "cumulative",
    unit: "eok",
    showShare: true,
  });
  expect(barOpacityOf({ colors: ["ind-1"], width: 1 }, "foreignFlow")).toBe(0.72);
  expect(barOpacityOf({ colors: ["ind-1"], width: 1 }, "programFlow")).toBe(0.72);
  expect(readSpecShape({ ...cvd, showWhale: "yes" })).toBeNull();
  expect(readSpecShape({ ...prog, showShare: 1 })).toBeNull();
  expect(readSpecShape({ ...prog, displayMode: "area" })).toBeNull();
  expect(readSpecShape({ ...foreign, aggregation: "weekly" })).toBeNull();
  expect(readSpecShape({ ...inst, unit: "krw" })).toBeNull();
});

test("여러 지표를 한 패널에 합치고 분리·순서 변경·축 전환하며 v2로 저장·복원한다", () => {
  const make = ids();
  const base: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      { id: "vol", spec: { kind: "volume", maPeriod: 20 }, panel: "p-vol", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } },
      { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: { colors: ["ind-3"], width: 1 } },
    ],
    panels: [
      { id: "p-vol", stretch: 0.25 },
      { id: "p-rsi", stretch: 0.25 },
      { id: "p-macd", stretch: 0.25 },
    ],
  };

  const merged = mergeIndicatorIntoPanel(base, "rsi", "p-vol");
  expect(merged.panels).toEqual([{ id: "p-vol", stretch: MERGED_PANEL_MIN_STRETCH }, { id: "p-macd", stretch: 0.25 }]);
  expect(merged.indicators.map((i) => [i.id, i.panel])).toEqual([["vol", "p-vol"], ["rsi", "p-vol"], ["macd", "p-macd"]]);
  expect(parseChartSettings(JSON.parse(JSON.stringify(merged)))).toEqual(merged);

  const withAxis = setIndicatorAxis(merged, "rsi", "overlay");
  expect(withAxis.indicators.find((i) => i.id === "rsi")?.axis).toBe("overlay");
  expect(parseChartSettings(JSON.parse(JSON.stringify(withAxis)))).toEqual(withAxis);
  expect(setIndicatorAxis(withAxis, "rsi", "auto").indicators.find((i) => i.id === "rsi")).not.toHaveProperty("axis");

  const rsiTookRight = takeRightAxis(merged, "rsi");
  expect(rsiTookRight.indicators.map((i) => i.axis)).toEqual([undefined, "right", undefined]);
  const volumeTookRight = takeRightAxis(rsiTookRight, "vol");
  expect(volumeTookRight.indicators.map((i) => i.axis)).toEqual(["right", undefined, undefined]);

  const removedOne = removeIndicator(withAxis, "rsi");
  expect(removedOne.panels.map((p) => p.id)).toEqual(["p-vol", "p-macd"]);
  expect(parseChartSettings(removedOne)).toEqual(removedOne);

  const volOverPrice = setIndicatorPlacement(withAxis, "vol", "price");
  expect(volOverPrice.panels.map((p) => p.id)).toEqual(["p-vol", "p-macd"]);
  expect(volOverPrice.indicators.find((i) => i.id === "vol")?.panel).toBe("price");
  expect(parseChartSettings(volOverPrice)).toEqual(volOverPrice);

  const split = splitIndicatorToNewPanel(withAxis, "rsi", 2, make);
  expect(split.panels.map((p) => p.id)).toEqual(["p-vol", "p-macd", "id-1"]);
  expect(split.indicators.find((i) => i.id === "rsi")).toMatchObject({ panel: "id-1" });
  expect(split.indicators.find((i) => i.id === "rsi")).not.toHaveProperty("axis");
  expect(parseChartSettings(split)).toEqual(split);

  const reordered = splitIndicatorToNewPanel(split, "macd", 0, make);
  expect(reordered.panels.map((p) => p.id)).toEqual(["p-macd", "p-vol", "id-1"]);
  expect(reorderPanel(reordered, "p-macd", 3).panels.map((p) => p.id)).toEqual(["p-vol", "id-1", "p-macd"]);
});

test("패널당 최대 지표 개수를 넘겨 합치지 않는다", () => {
  const indicators: IndicatorConfig[] = Array.from({ length: MAX_INDICATORS_PER_PANEL + 1 }, (_, i) => ({
    id: `r${i}`,
    spec: { kind: "rsi", period: 14 + i, signal: null },
    panel: i < MAX_INDICATORS_PER_PANEL ? "p-full" : "p-extra",
    visible: true,
    style: { colors: ["ind-1"], width: 1 },
  }));
  const full: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators,
    panels: [{ id: "p-full", stretch: 0.4 }, { id: "p-extra", stretch: 0.25 }],
  };
  expect(mergeIndicatorIntoPanel(full, `r${MAX_INDICATORS_PER_PANEL}`, "p-full")).toBe(full);
});

test("sameIndicatorStyle은 정규화된 스타일을 구조 비교하고 일목 구버전 스팬 색은 style.colors로 옮기며 잘못된 색 하나는 기본값으로 복구한다", () => {
  const baseStyle: IndicatorConfig["style"] = { colors: ["ind-1"], width: 1 };
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE } })).toBe(true);
  expect(ichimokuStyleOf(baseStyle)).toEqual(DEFAULT_ICHIMOKU_STYLE);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showCloud: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showConversion: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showBase: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showSpanA: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showSpanB: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showLagging: false } })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", baseStyle, { ...baseStyle, ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, cloudOpacity: 0.3 } })).toBe(false);
  const orange = normalizeHex("#F49C73")!;
  const teal = normalizeHex("#2AA89A")!;
  expect(sameIndicatorStyle("ichimoku", { colors: ["ind-1", "ind-2", orange, "down", "ind-5"], width: 1 }, { colors: ["ind-1", "ind-2", teal, "down", "ind-5"], width: 1 })).toBe(false);
  expect(sameIndicatorStyle("ichimoku", { colors: ["ind-1", "ind-2", orange, teal, "ind-5"], width: 1 }, { colors: ["ind-1", "ind-2", orange, teal, "ind-5"], width: 1 })).toBe(true);

  const saved = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      {
        id: "ichi-1",
        spec: { kind: "ichimoku" as const, conversion: 9, base: 26, spanB: 52, displacement: 26 },
        panel: "price" as const,
        visible: true,
        style: {
          colors: ["ind-2" as const, "ind-3" as const, orange, teal, "ind-6" as const],
          width: 1 as const,
          ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, showConversion: false, showLagging: false, cloudOpacity: 0.28 },
        },
      },
    ],
  };
  expect(parseChartSettings(saved)).toEqual(saved);

  const legacyCloudColors = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      {
        id: "ichi-2",
        spec: { kind: "ichimoku" as const, conversion: 9, base: 26, spanB: 52, displacement: 26 },
        panel: "price" as const,
        visible: true,
        style: {
          colors: ["ind-2" as const],
          width: 1 as const,
          ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, spanAColor: orange, spanBColor: teal },
        },
      },
    ],
  };
  const migrated = parseChartSettings(legacyCloudColors);
  expect(migrated.indicators.find((i) => i.id === "ichi-2")!.style).toEqual({
    colors: ["ind-2", "ind-3", orange, teal, "ind-6"],
    width: 1,
    ichimoku: DEFAULT_ICHIMOKU_STYLE,
  });

  const invalidCloudColor = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      {
        id: "ichi-3",
        spec: { kind: "ichimoku" as const, conversion: 9, base: 26, spanB: 52, displacement: 26 },
        panel: "price" as const,
        visible: true,
        style: {
          colors: ["ind-2", "ind-3", "not-a-color", "ind-5", "ind-6"],
          width: 1,
          ichimoku: { ...DEFAULT_ICHIMOKU_STYLE, spanAColor: "not-a-hex" },
        },
      },
    ],
  };
  const recovered = parseChartSettings(invalidCloudColor);
  expect(recovered.indicators).toHaveLength(SAVED_CHART_BASE_SETTINGS.indicators.length + 1);
  expect(recovered.indicators.find((i) => i.id === "ichi-3")!.style.colors).toEqual(["ind-2", "ind-3", "up", "ind-5", "ind-6"]);
});

test("봉 주기 14종은 6개 주기 프로필로 묶이며 분봉 9종은 모두 minute 프로필이다", () => {
  for (const minute of ["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m"] as const) {
    expect(periodProfileOf(minute)).toBe("minute");
  }
  expect(periodProfileOf("D")).toBe("D");
  expect(periodProfileOf("W")).toBe("W");
  expect(periodProfileOf("M")).toBe("M");
  expect(periodProfileOf("Q")).toBe("Q");
  expect(periodProfileOf("Y")).toBe("Y");
  expect(PERIOD_PROFILES).toEqual(["minute", "D", "W", "M", "Q", "Y"]);
  expect(PERIOD_PROFILE_LABEL).toEqual({
    minute: "분봉",
    D: "일봉",
    W: "주봉",
    M: "월봉",
    Q: "분기봉",
    Y: "연봉",
  });
});

test("주기별 설정 추출과 적용은 비교 종목과 봉 값 등락률을 제외하고 표시·축·시간·지표·패널만 교체한다", () => {
  const sourcePeriod = extractPeriodSettings(rsi);
  expect(sourcePeriod).not.toHaveProperty("v");
  expect(sourcePeriod).not.toHaveProperty("compare");
  expect(sourcePeriod).not.toHaveProperty("showOhlcChange");
  const target: ChartSettings = { ...SAVED_CHART_BASE_SETTINGS, compare: ["000660", "035420"], showOhlcChange: true };
  const applied = applyPeriodSettings(target, sourcePeriod);
  expect(applied).toEqual({ ...rsi, compare: ["000660", "035420"], showOhlcChange: true });
  expect(applied.indicators).not.toBe(sourcePeriod.indicators);
  expect(samePeriodSettings(extractPeriodSettings(applied), sourcePeriod)).toBe(true);
  expect(samePeriodSettings(sourcePeriod, CODE_DEFAULT_PERIOD_SETTINGS.D)).toBe(false);
});

test("v1·v2 옛 chartSettings와 byPeriod 번들을 하위 호환으로 읽고 왕복 직렬화한다", () => {
  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: ["000660"], panels: [] };
  expect(parseChartSettingsBundle(v1, "D")).toEqual({
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, style: "bar", scale: "log", compare: ["000660"] },
  });

  const v2 = parseChartSettingsBundle(rsi, "D");
  expect(v2).toEqual({ chartSettings: rsi });
  expect(serializeChartSettingsBundle(v2.chartSettings, "D", v2.settingsByPeriod)).toEqual(rsi);

  const minuteSlot = extractPeriodSettings({ ...SAVED_CHART_BASE_SETTINGS, showDaySeparators: true, regularHoursOnly: true, visibleBars: 180 });
  const weeklySlot = extractPeriodSettings({ ...SAVED_CHART_BASE_SETTINGS, style: "area", scale: "log" });
  const wire = serializeChartSettingsBundle(rsi, "D", { minute: minuteSlot, W: weeklySlot, D: extractPeriodSettings(SAVED_CHART_BASE_SETTINGS) });
  expect(wire).toEqual({ ...rsi, byPeriod: { minute: minuteSlot, W: weeklySlot } });
  expect(parseChartSettingsBundle(JSON.parse(JSON.stringify(wire)), "D")).toEqual({
    chartSettings: rsi,
    settingsByPeriod: { minute: minuteSlot, W: weeklySlot },
  });
});

test("byPeriod 안에 깨진 주기 슬롯이 있어도 활성 설정과 정상 슬롯은 보존하고 경고한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const validWeekly = extractPeriodSettings({ ...SAVED_CHART_BASE_SETTINGS, style: "bar" });
  const bundle = parseChartSettingsBundle(
    { ...rsi, byPeriod: { W: validWeekly, minute: { style: "broken" }, D: validWeekly, future: validWeekly } },
    "D",
  );
  expect(bundle).toEqual({
    chartSettings: rsi,
    settingsByPeriod: { W: validWeekly },
  });
  expect(warn).toHaveBeenCalledOnce();
  expect(parsePeriodChartSettings({ ...validWeekly, compare: ["005930"], showOhlcChange: false })).toEqual(validWeekly);
  expect(parseChartPeriodTemplates({ minute: { ...validWeekly, showOhlcChange: false }, bad: validWeekly })).toEqual({
    templates: { minute: validWeekly },
    clean: false,
  });
  expect(parseChartPeriodTemplates({ minute: { ...validWeekly, showOhlcChange: false } })).toEqual({
    templates: { minute: validWeekly },
    clean: true,
  });
});

test("mergePeriodSettings는 all 범위에서 전체를 깊은 복사하고 indicators 범위에서는 표시·축·시간 설정을 보존한 채 지표와 패널만 깊은 복사해 교체한다", () => {
  const target = extractPeriodSettings({
    ...SAVED_CHART_BASE_SETTINGS,
    style: "bar",
    scale: "log",
    visibleBars: 180,
    showExtremes: true,
    showLegend: false,
    showOhlcChange: true,
    extremeBasis: "extreme",
    showDaySeparators: true,
    showHorzGrid: false,
    showVertGrid: false,
    regularHoursOnly: true,
    candlesOnTop: true,
    scalePriceOnly: true,
  });
  const source = extractPeriodSettings(rsi);

  const mergedAll = mergePeriodSettings(target, source, "all");
  expect(mergedAll).toEqual(source);
  expect(mergedAll).not.toBe(source);
  expect(mergedAll.indicators).not.toBe(source.indicators);
  expect(mergedAll.panels).not.toBe(source.panels);
  mergedAll.indicators[0]!.visible = true;
  expect(source.indicators[0]!.visible).toBe(false);

  const mergedIndicators = mergePeriodSettings(target, source, "indicators");
  expect(mergedIndicators).toEqual({
    ...target,
    indicators: source.indicators,
    panels: source.panels,
  });
  expect(mergedIndicators.indicators).not.toBe(source.indicators);
  expect(mergedIndicators.panels).not.toBe(source.panels);
  mergedIndicators.indicators[0]!.style.width = 5;
  mergedIndicators.panels[0]!.stretch = 0.9;
  expect(source.indicators[0]!.style.width).toBe(2);
  expect(source.panels[0]!.stretch).toBe(0.3);

  const emptySource: typeof source = { ...source, indicators: [], panels: [] };
  const cleared = mergePeriodSettings(target, emptySource, "indicators");
  expect(cleared).toEqual({ ...target, indicators: [], panels: [] });
});

test("volumeProfile 설정 파싱은 유효 범위(bins 4~200, valueAreaPct 10~100) 밖의 항목을 거부한다", () => {
  const valid = parseChartSettings({
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    panels: [],
    indicators: [
      { id: "vp-ok", spec: { kind: "volumeProfile", mode: "vrvp", bins: 32, showDelta: true, valueAreaPct: 70 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
  });
  expect(valid.indicators.map((i) => i.id)).toEqual(["vp-ok"]);

  const invalidBins = parseChartSettings({
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    panels: [],
    indicators: [
      { id: "vp-low-bins", spec: { kind: "volumeProfile", mode: "vrvp", bins: 2, showDelta: true, valueAreaPct: 70 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
  });
  expect(invalidBins.indicators.some((i) => i.id === "vp-low-bins")).toBe(false);

  const invalidVa = parseChartSettings({
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    panels: [],
    indicators: [
      { id: "vp-low-va", spec: { kind: "volumeProfile", mode: "session", bins: 32, showDelta: false, valueAreaPct: 5 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
  });
  expect(invalidVa.indicators.some((i) => i.id === "vp-low-va")).toBe(false);
});

test("freshWall 설정은 display를 저장·복원하고 display가 없는 옛 설정은 number로 읽으며 잘못된 값은 거절한다", () => {
  const base = { kind: "freshWall" as const, windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 };
  expect(readSpecShape(base)).toEqual({ ...base, display: "number" });

  for (const display of ["number", "line", "both"] as const) {
    const spec = { ...base, display };
    expect(readSpecShape(spec)).toEqual(spec);
    const saved: ChartSettings = {
      ...SAVED_CHART_BASE_SETTINGS,
      panels: [],
      indicators: [
        { id: `fw-${display}`, spec, panel: "price", visible: true, style: { colors: ["down", "up"], width: 1 } },
      ],
    };
    expect(parseChartSettings(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  }

  const legacySaved = {
    ...SAVED_CHART_BASE_SETTINGS,
    panels: [],
    indicators: [
      { id: "fw-legacy", spec: base, panel: "price", visible: true, style: { colors: ["down", "up"], width: 1 } },
    ],
  };
  expect(parseChartSettings(JSON.parse(JSON.stringify(legacySaved))).indicators[0]!.spec).toEqual({
    ...base,
    display: "number",
  });

  for (const invalidDisplay of ["box", "", null, 1, true]) {
    expect(readSpecShape({ ...base, display: invalidDisplay })).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const parsed = parseChartSettings({
      ...SAVED_CHART_BASE_SETTINGS,
      panels: [],
      indicators: [
        { id: "fw-bad", spec: { ...base, display: invalidDisplay }, panel: "price", visible: true, style: { colors: ["down", "up"], width: 1 } },
      ],
    });
    expect(parsed).toEqual(defaultChartSettings("D"));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  }
});

test("가격 패널 지표 순서 변경은 앵커 기준으로 옮기고 숨은 가격 지표와 패널 설정을 보존한다", () => {
  const style = { colors: ["ind-1" as const], width: 1 as const };
  const base: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    indicators: [
      { id: "vol", spec: { kind: "volume", maPeriod: null }, panel: "p-vol", visible: true, style },
      { id: "qd", spec: { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.6, aboveBars: false }, panel: "price", visible: true, style: { colors: ["down", "up"], width: 1 } },
      { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style },
      { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style },
      { id: "ma20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style },
      { id: "bb", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style },
    ],
    panels: [
      { id: "p-vol", stretch: 0.25 },
      { id: "p-rsi", stretch: 0.25 },
    ],
  };

  expect(reorderPriceIndicator(base, "rsi", { beforeId: "ma5" })).toBe(base);
  expect(reorderPriceIndicator(base, "missing", { beforeId: "ma5" })).toBe(base);
  expect(reorderPriceIndicator(base, "ma5", { beforeId: "ma5" })).toBe(base);
  expect(reorderPriceIndicator(base, "ma5", { beforeId: "rsi" })).toBe(base);
  expect(reorderPriceIndicator(base, "ma20", { beforeId: "bb" })).toBe(base);

  const movedToEnd = reorderPriceIndicator(base, "ma5", { afterId: "bb" });
  expect(movedToEnd.indicators.map((i) => i.id)).toEqual(["vol", "qd", "rsi", "ma20", "bb", "ma5"]);
  expect(movedToEnd.panels).toBe(base.panels);

  const movedBeforeMa20 = reorderPriceIndicator(movedToEnd, "ma5", { beforeId: "ma20" });
  expect(movedBeforeMa20.indicators.map((i) => i.id)).toEqual(["vol", "qd", "rsi", "ma5", "ma20", "bb"]);
});

test("오른쪽 여백이 없는 옛 저장값과 주기 템플릿은 6으로 읽고 유효한 0~100은 왕복하며 잘못된 값은 거절한다", () => {
  const { rightOffset: _missing, ...legacyV2 } = rsi;
  expect(parseChartSettings(legacyV2)).toEqual({ ...rsi, rightOffset: 6 });

  const v1 = { v: 1, style: "bar", scale: "log", indicators: [], compare: [], panels: [] };
  expect(parseChartSettings(v1).rightOffset).toBe(6);
  expect(parseChartSettings({ ...v1, rightOffset: 24 }).rightOffset).toBe(24);

  const legacyTemplate = extractPeriodSettings(rsi);
  const { rightOffset: _tmplMissing, ...withoutOffset } = legacyTemplate;
  expect(parseChartPeriodTemplates({ D: withoutOffset })).toEqual({
    templates: { D: { ...legacyTemplate, rightOffset: 6 } },
    clean: true,
  });

  for (const valid of [0, 3, 6, 12, 24, 100]) {
    expect(parseChartSettings({ ...rsi, rightOffset: valid }).rightOffset).toBe(valid);
  }

  for (const bad of [-1, 101, 1.5, null, "6"]) {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseChartSettings({ ...rsi, rightOffset: bad })).toEqual(defaultChartSettings("D"));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  }

  expect(samePeriodSettings(extractPeriodSettings({ ...rsi, rightOffset: 6 }), extractPeriodSettings({ ...rsi, rightOffset: 12 }))).toBe(false);
  expect(samePeriodSettings(extractPeriodSettings({ ...rsi, rightOffset: 12 }), extractPeriodSettings({ ...rsi, rightOffset: 12 }))).toBe(true);

  expect(sanitizeChartSettings({ ...rsi, style: "broken", rightOffset: 24 }).rightOffset).toBe(24);
  expect(sanitizeChartSettings({ ...rsi, style: "broken", rightOffset: 150 }).rightOffset).toBe(6);
  expect(sanitizeChartSettings({ style: "candle", scale: "normal", rightOffset: 18 }).rightOffset).toBe(18);
});

test("프로그램 수급의 그래프는 저장한 값을 읽고 값이 없거나 모르는 값이면 면으로 읽는다", () => {
  const saved = { kind: "programFlow", view: "lineOscillator", displayMode: "histogram", aggregation: "cumulative", unit: "shares", showShare: true } as const;
  expect(readSpecShape(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  expect(readSpecShape({ ...saved, view: undefined })).toEqual({ ...saved, view: "area" });
  expect(readSpecShape({ ...saved, view: "unknown" })).toEqual({ ...saved, view: "area" });
  expect(readSpecShape({ kind: "programFlow", showShare: false })).toMatchObject({ view: "area" });
});

test("그래프 값이 없는 옛 수급 지표는 보던 모양에 맞는 그래프로 읽는다", () => {
  const viewOf = (raw: Record<string, unknown>) => {
    const spec = readSpecShape(raw);
    return spec && "view" in spec ? spec.view : null;
  };
  const foreign = (displayMode: string, aggregation: string) => viewOf({ kind: "foreignFlow", displayMode, aggregation, unit: "eok" });
  expect(foreign("histogram", "bar")).toBe("oscillator");
  expect(foreign("line", "bar")).toBe("oscillator");
  expect(foreign("histogram", "cumulative")).toBe("area");
  expect(foreign("line", "cumulative")).toBe("area");
  expect(foreign("both", "bar")).toBe("lineOscillator");
  const broker = (displayMode: string) => viewOf({ kind: "foreignBrokerFlow", source: "auto", displayMode });
  expect([broker("histogram"), broker("line"), broker("both")]).toEqual(["oscillator", "area", "lineOscillator"]);
  expect(viewOf({ kind: "institutionFlow", view: "line", displayMode: "histogram", aggregation: "bar", unit: "eok" })).toBe("line");
  expect([viewOf({ kind: "quoteRatio" }), viewOf({ kind: "quoteRatio", view: "line" })]).toEqual(["area", "line"]);
  expect(viewOf({ kind: "quoteTotals", view: "netLine" })).toBe("netLine");
});

test("지표 알림을 끈 것은 저장하고 다시 읽어도 남고, 다시 켜면 칸이 없어진다", () => {
  const base = SAVED_CHART_BASE_SETTINGS;
  const id = base.indicators[0]!.id;
  const off = updateIndicator(base, id, { alertsOff: true });
  const reloaded = parseChartSettings(JSON.parse(JSON.stringify(off)));
  expect(reloaded.indicators[0]!.alertsOff).toBe(true);
  expect(updateIndicator(reloaded, id, { visible: false }).indicators[0]!.alertsOff).toBe(true);
  const on = updateIndicator(reloaded, id, { alertsOff: undefined });
  expect(on.indicators[0]).not.toHaveProperty("alertsOff");
  expect(parseChartSettings(JSON.parse(JSON.stringify(on))).indicators[0]).not.toHaveProperty("alertsOff");
});

test("내 평단 선·내 매매·봉 남은 시간은 새 차트에서도 저장된 차트에서도 처음에는 꺼져 있다", () => {
  const off = { averageLine: { on: false }, showOwnTrades: false, showBarCountdown: false };
  for (const period of ["5m", "D"] as const) expect(defaultChartSettings(period)).toMatchObject(off);
  const { averageLine: _line, showOwnTrades: _trades, showBarCountdown: _left, ...older } = rsi;
  expect(parseChartSettings(older)).toMatchObject(off);
  expect(parseChartSettings({ ...rsi, averageLine: 1, showOwnTrades: "true" })).toEqual(rsi);
});

test("켠 내 평단 선·내 매매·봉 남은 시간을 그대로 읽는다", () => {
  const on = { ...rsi, averageLine: { ...DEFAULT_AVERAGE_LINE, on: true, width: 2 as const }, showOwnTrades: true, showBarCountdown: true };
  expect(parseChartSettings(on)).toEqual(on);
});
