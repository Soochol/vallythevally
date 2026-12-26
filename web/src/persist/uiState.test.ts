import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_DAY_LEVELS } from "../chart/dayLevels";
import { DEFAULT_PRICE_LINE } from "../chart/priceLine";
import { DEFAULT_UI_PREFS, parseUiState, readCoachState, toUiState, withCoachState } from "./uiState";

afterEach(() => vi.restoreAllMocks());

test("옛 라이트 설정은 다크로 옮기고 다른 설정과 모르는 키는 보존한다", () => {
  const raw = {
    lastLayoutId: "L1",
    theme: "light",
    recentSymbols: ["005930"],
    mergedWatchLists: { W2: ["G1", "G2"] },
    watchColumns: ["price", "volume"],
    drawing: DEFAULT_UI_PREFS.drawing,
    lastMinute: "10m",
    collapsedWatchGroups: ["G1"],
    placementMode: "canvas",
    venue: "krx",
    phone: { symbol: "000660" },
  };
  const { prefs, extra } = parseUiState(raw);
  expect(prefs).toEqual({
    lastLayoutId: "L1",
    theme: "dark",
    recentSymbols: ["005930"],
    watchColumns: ["price", "volume"],
    drawing: DEFAULT_UI_PREFS.drawing,
    lastMinute: "10m",
    placementMode: "canvas",
    venue: "krx",
    orderSettings: DEFAULT_UI_PREFS.orderSettings,
    orderEntries: {},
    hotkeys: {},
    bookReplay: false,
    replayFutureBars: "dim",
    brokers: DEFAULT_UI_PREFS.brokers,
    chartPeriodTemplates: {},
    tradeHighlight: DEFAULT_UI_PREFS.tradeHighlight,
    tradesMinWon: 0,
    whaleMinWon: 50_000_000,
    keepDateOnPeriodChange: false,
    crosshairSync: DEFAULT_UI_PREFS.crosshairSync,
    journalRules: [],
    sounds: DEFAULT_UI_PREFS.sounds,
  });
  const { mergedWatchLists: _retired, collapsedWatchGroups: _retiredCollapsed, ...keptRaw } = raw;
  expect(extra).toEqual({ phone: { symbol: "000660" } });
  expect(toUiState(prefs, extra)).toEqual({ ...keptRaw, theme: "dark", placementMode: "canvas", orderSettings: DEFAULT_UI_PREFS.orderSettings, orderEntries: {}, hotkeys: {}, bookReplay: false, replayFutureBars: "dim", brokers: DEFAULT_UI_PREFS.brokers, chartPeriodTemplates: {}, tradeHighlight: DEFAULT_UI_PREFS.tradeHighlight, tradesMinWon: 0, whaleMinWon: 50_000_000, keepDateOnPeriodChange: false, crosshairSync: DEFAULT_UI_PREFS.crosshairSync, journalRules: [], sounds: DEFAULT_UI_PREFS.sounds });
});

test("옛 문서에 남은 profile은 화면 설정으로 읽지 않고 경고 없이 그대로 되돌려 쓴다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs, extra } = parseUiState({ lastLayoutId: "L1", theme: "dark", profile: { displayName: "수진" } });
  expect(prefs).toEqual({ ...DEFAULT_UI_PREFS, lastLayoutId: "L1" });
  expect(toUiState(prefs, extra)).toMatchObject({ profile: { displayName: "수진" } });
  expect(warn).not.toHaveBeenCalled();
});

test("마이그레이션이 넣은 처음 값(접힘·최근 종목 없음)은 경고 없이 기본값을 채운다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: "L1", theme: "dark" }).prefs).toEqual({ ...DEFAULT_UI_PREFS, lastLayoutId: "L1" });
  expect(warn).not.toHaveBeenCalled();
});

test("틀린 값은 그 키만 기본값으로 바꾸고 콘솔에 남긴다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs } = parseUiState({ lastLayoutId: 3, theme: "blue", recentSymbols: [1], activeWatchlistId: 1, watchColumns: ["price", "bid"] });
  expect(prefs).toEqual(DEFAULT_UI_PREFS);
  expect(warn).toHaveBeenCalledOnce();
});

test("최근 본 종목은 10개까지만 읽는다", () => {
  const codes = Array.from({ length: 12 }, (_, i) => String(i).padStart(6, "0"));
  expect(parseUiState({ lastLayoutId: null, theme: "dark", recentSymbols: codes }).prefs.recentSymbols).toEqual(codes.slice(0, 10));
});

test("객체가 아니면 기본값으로 연다", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState([1, 2])).toEqual({ prefs: DEFAULT_UI_PREFS, extra: {} });
});

test("고른 열은 저장한 차례를 지키고, 겹치면 틀린 값으로 본다", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark", watchColumns: ["volume", "price"] }).prefs.watchColumns).toEqual(["volume", "price"]);
  expect(parseUiState({ lastLayoutId: null, theme: "dark", watchColumns: ["price", "tradedValue", "program", "whale"] }).prefs.watchColumns).toEqual(["price", "tradedValue", "program", "whale"]);
  expect(parseUiState({ lastLayoutId: null, theme: "dark", watchColumns: [] }).prefs.watchColumns).toEqual([]);
  expect(parseUiState({ lastLayoutId: null, theme: "dark", watchColumns: ["price", "price"] }).prefs.watchColumns).toEqual(DEFAULT_UI_PREFS.watchColumns);
});

test("마지막 분봉은 왕복하고, 없으면 경고 없이 3분, 분봉이 아니면 3분으로 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, lastMinute: "30m" });
  expect(parseUiState(toUiState(prefs, extra)).prefs.lastMinute).toBe("30m");
  const { lastMinute: _minute, ...older } = DEFAULT_UI_PREFS;
  expect(parseUiState(older).prefs.lastMinute).toBe("3m");
  expect(warn).not.toHaveBeenCalled();
  for (const lastMinute of ["D", "M", "bad", 3, null]) expect(parseUiState({ ...DEFAULT_UI_PREFS, lastMinute }).prefs.lastMinute).toBe("3m");
  expect(warn).toHaveBeenCalledTimes(5);
});

test("없어진 고정 분봉은 경고 없이 읽고 버려 다시 저장하지 않는다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { lastMinute: _minute, ...older } = DEFAULT_UI_PREFS;
  const { prefs, extra } = parseUiState({ ...older, pinnedMinutes: ["5m", "60m", "D", "bad", 3], future: true });
  expect(prefs).toEqual(DEFAULT_UI_PREFS);
  expect(extra).toEqual({ future: true });
  expect(toUiState(prefs, extra)).not.toHaveProperty("pinnedMinutes");
  expect(warn).not.toHaveBeenCalled();
});

test("없어진 접힌 관심종목 그룹(collapsedWatchGroups)은 값이 틀려도 경고 없이 버려 다시 저장하지 않는다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const collapsedWatchGroups of [["G1", "G2"], ["G1", 3], "bad", null]) {
    const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, collapsedWatchGroups, future: true });
    expect(prefs).toEqual(DEFAULT_UI_PREFS);
    expect(extra).toEqual({ future: true });
    expect(toUiState(prefs, extra)).not.toHaveProperty("collapsedWatchGroups");
  }
  expect(warn).not.toHaveBeenCalled();
});

test("없어진 지표 창 방식 값은 경고 없이 버린다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, indicatorWindow: "inspector" });
  expect(toUiState(prefs, extra)).not.toHaveProperty("indicatorWindow");
  expect(warn).not.toHaveBeenCalled();
});

test("없어진 오른쪽 패널 설정은 값이 틀려도 경고 없이 읽고 버려 다시 저장하지 않는다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const old of [{ rightPanel: "screener", panelWidth: 520, watchCollapsed: true, rightPanelWidth: "wide" }, { rightPanel: "bad", panelWidth: "wide", watchCollapsed: "yes" }]) {
    const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, ...old, future: 1 });
    expect(prefs).toEqual(DEFAULT_UI_PREFS);
    expect(extra).toEqual({ future: 1 });
    const saved = toUiState(prefs, extra);
    for (const key of Object.keys(old)) expect(saved).not.toHaveProperty(key);
  }
  expect(warn).not.toHaveBeenCalled();
});


test("고정 드로잉 도구는 도구 이름만 중복 없이 읽고 새로고침용 UI 상태에 왕복한다", () => {
  const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, drawing: { pinnedTools: ["hline", "trendline", "hline", "wrong", null], future: 9 } });
  expect(prefs.drawing.pinnedTools).toEqual(["hline", "trendline"]);
  expect(parseUiState(toUiState(prefs, extra)).prefs.drawing).toEqual(prefs.drawing);
  expect(parseUiState({ ...DEFAULT_UI_PREFS, drawing: { pinnedTools: "hline" } }).prefs.drawing.pinnedTools).toEqual(DEFAULT_UI_PREFS.drawing.pinnedTools);
});


test("창 배치 방식은 없거나 틀리면 캔버스이고 도킹·캔버스 설정은 왕복한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { placementMode: _mode, ...older } = DEFAULT_UI_PREFS;
  expect(parseUiState(older).prefs.placementMode).toBe("canvas");
  expect(warn).not.toHaveBeenCalled();
  expect(parseUiState({ ...older, placementMode: "free" }).prefs.placementMode).toBe("canvas");
  expect(warn).toHaveBeenCalledOnce();
  for (const mode of ["dock", "canvas"] as const) {
    const state = parseUiState({ ...older, placementMode: mode });
    expect(state.prefs.placementMode).toBe(mode);
    expect(state.extra).not.toHaveProperty("placementMode");
    expect(parseUiState(toUiState(state.prefs, state.extra)).prefs.placementMode).toBe(mode);
  }
});

test("옛 layoutMode 키는 도킹이어도 캔버스로 열고 다시 저장할 때 버린다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { placementMode: _mode, ...older } = DEFAULT_UI_PREFS;
  const state = parseUiState({ ...older, layoutMode: "dock" });
  expect(state.prefs.placementMode).toBe("canvas");
  expect(state.extra).not.toHaveProperty("layoutMode");
  expect(toUiState(state.prefs, state.extra)).not.toHaveProperty("layoutMode");
  expect(parseUiState({ ...older, layoutMode: "canvas", placementMode: "dock" }).prefs.placementMode).toBe("dock");
  expect(warn).not.toHaveBeenCalled();
});

test("거래소는 통합·KRX·NXT만 받고 없거나 틀리면 통합이다", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ venue: "nxt" }).prefs.venue).toBe("nxt");
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.venue).toBe("combined");
  expect(parseUiState({ venue: "KRX" }).prefs.venue).toBe("combined");
});

test("바꾼 단축키는 없거나 객체가 아니면 빈 값이고, 없을 때만 경고 없이 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.hotkeys).toEqual({});
  expect(warn).not.toHaveBeenCalled();
  for (const hotkeys of [null, [], "KeyQ", 3]) expect(parseUiState({ lastLayoutId: null, theme: "dark", hotkeys }).prefs.hotkeys).toEqual({});
  expect(warn).toHaveBeenCalledTimes(4);
});

test("바꾼 단축키는 모르는 동작·틀린 키·바꿀 수 없는 키를 버리고 경고한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs } = parseUiState({
    theme: "dark",
    hotkeys: { "period:D": ["KeyQ", "Ctrl+KeyW", "Escape", "Shift+Ctrl+KeyA", "KeyZZ", 7], nothing: ["KeyA"], "tool:trendline": "KeyA", "tool:rect": [] },
  });
  expect(prefs.hotkeys).toEqual({ "period:D": ["KeyQ"], "tool:rect": [] });
  expect(warn).toHaveBeenCalledOnce();
});

test("두 동작이 같은 키를 가지면 동작 목록 앞쪽만 남기고 경고한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs } = parseUiState({ lastLayoutId: null, theme: "dark", hotkeys: { "period:D": ["KeyQ"], "period:W": ["KeyQ", "KeyE"], "tool:text": ["KeyQ"] } });
  expect(prefs.hotkeys).toEqual({ "period:D": ["KeyQ"], "period:W": ["KeyE"], "tool:text": [] });
  expect(warn).toHaveBeenCalledOnce();
});

test("바꾼 단축키는 그대로 왕복하고 기본값과 같은 동작은 저장하지 않는다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const hotkeys = { "period:D": ["KeyQ"], "tool:trendline": [], "tool:fib": ["Alt+KeyP"] };
  const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", hotkeys: { ...hotkeys, "period:W": ["KeyW"] } });
  expect(toUiState(prefs, extra).hotkeys).toEqual(hotkeys);
  expect(warn).not.toHaveBeenCalled();
});

test("옛 저장값의 사용자 지정 단축키가 새 기본 키와 겹치면 경고 없이 사용자 지정을 지키고 새 기본 키 쪽을 비운다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", hotkeys: { toggleLog: ["Digit4"] } });
  expect(prefs.hotkeys).toEqual({ "period:10m": [], toggleLog: ["Digit4"] });
  expect(toUiState(prefs, extra).hotkeys).toEqual({ "period:10m": [], toggleLog: ["Digit4"] });
  expect(warn).not.toHaveBeenCalled();
});

test("없어진 pageLink 설정은 값이 틀려도 경고 없이 읽고 버려 다시 저장하지 않는다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const pageLink of ["a", "d", null, "z", 3]) {
    const { prefs, extra } = parseUiState({ ...DEFAULT_UI_PREFS, pageLink, future: 1 });
    expect(prefs).toEqual(DEFAULT_UI_PREFS);
    expect(extra).toEqual({ future: 1 });
    expect(toUiState(prefs, extra)).not.toHaveProperty("pageLink");
  }
  expect(warn).not.toHaveBeenCalled();
});

test("호가주문 기억은 틀린 항목만 버리고 저장 때 그대로 돌려준다", () => {
  const raw = { orderEntries: { "L1|order|005930": { quantity: 37, usedAt: 9 }, "L1|order|000660": { quantity: 0, usedAt: 1 } } };
  const { prefs, extra } = parseUiState(raw);
  expect(prefs.orderEntries).toEqual({ "L1|order|005930": { quantity: 37, usedAt: 9 } });
  expect(extra).toEqual({});
  expect(toUiState(prefs, extra)["orderEntries"]).toEqual(prefs.orderEntries);
  expect(parseUiState({}).prefs.orderEntries).toEqual({});
});

test("호가 복기는 없으면 경고 없이 꺼짐, 불리언이면 왕복하고 틀리면 꺼짐으로 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.bookReplay).toBe(false);
  expect(warn).not.toHaveBeenCalled();
  const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", bookReplay: true });
  expect(prefs.bookReplay).toBe(true);
  expect(extra).toEqual({});
  expect(parseUiState(toUiState(prefs, extra)).prefs.bookReplay).toBe(true);
  const off = parseUiState({ lastLayoutId: null, theme: "dark", bookReplay: false });
  expect(off.prefs.bookReplay).toBe(false);
  expect(toUiState(off.prefs, off.extra)).toMatchObject({ bookReplay: false });
  expect(parseUiState({ lastLayoutId: null, theme: "dark", bookReplay: "yes" }).prefs.bookReplay).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
});

test("주기별 기본 템플릿은 유효한 프로필만 왕복하고 틀린 항목은 버리며 경고한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const validMinute = {
    style: "line",
    scale: "log",
    indicators: [],
    panels: [],
    visibleBars: 180,
    rightOffset: 6,
    showExtremes: true,
    showLegend: false,
    extremeBasis: "extreme",
    showDaySeparators: true,
    showHorzGrid: false,
    showVertGrid: true,
    regularHoursOnly: true,
    candlesOnTop: true,
    scalePriceOnly: true,
    dayLevels: DEFAULT_DAY_LEVELS,
    priceLine: DEFAULT_PRICE_LINE,
  };
  const { prefs, extra } = parseUiState({
    lastLayoutId: null,
    theme: "dark",
    chartPeriodTemplates: { minute: { ...validMinute, showOhlcChange: true } },
  });
  expect(prefs.chartPeriodTemplates).toEqual({ minute: validMinute });
  expect(parseUiState(toUiState(prefs, extra)).prefs.chartPeriodTemplates).toEqual({ minute: validMinute });
  expect(warn).not.toHaveBeenCalled();

  const partial = parseUiState({
    lastLayoutId: null,
    theme: "dark",
    chartPeriodTemplates: { minute: validMinute, D: { style: "bad" }, unknown: validMinute },
  });
  expect(partial.prefs.chartPeriodTemplates).toEqual({ minute: validMinute });
  expect(warn).toHaveBeenCalledOnce();
});

test("체결 하이라이트는 없으면 기본값이고 extra로 새지 않으며 왕복하고 이전 3단 형식을 마이그레이션한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.tradeHighlight).toEqual(DEFAULT_UI_PREFS.tradeHighlight);
  expect(warn).not.toHaveBeenCalled();

  const custom = { enabled: false, thresholdWon: 50_000_000, sound: true };
  const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", tradeHighlight: custom });
  expect(prefs.tradeHighlight).toEqual(custom);
  expect(extra).toEqual({});
  expect(parseUiState(toUiState(prefs, extra)).prefs.tradeHighlight).toEqual(custom);

  const migrated = parseUiState({
    lastLayoutId: null,
    theme: "dark",
    tradeHighlight: { enabled: true, tiersWon: [10_000_000, 30_000_000, 100_000_000], soundFrom: 2 },
  });
  expect(migrated.prefs.tradeHighlight).toEqual({ enabled: true, thresholdWon: 10_000_000, sound: true });
  expect(migrated.extra).toEqual({});

  const invalid = parseUiState({ lastLayoutId: null, theme: "dark", tradeHighlight: { enabled: true, tiersWon: [100_000_000, 30_000_000] } });
  expect(invalid.prefs.tradeHighlight).toEqual(DEFAULT_UI_PREFS.tradeHighlight);
  expect(invalid.extra).toEqual({});
});

test("체결 최소 금액 필터는 없으면 경고 없이 0이고 임의 원 금액을 왕복하며 옛 tradesMinAmount 키를 경고 없이 이전한다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.tradesMinWon).toBe(0);
  expect(warn).not.toHaveBeenCalled();

  for (const won of [0, 10_000_000, 50_000_000, 100_000_000]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", tradesMinWon: won });
    expect(prefs.tradesMinWon).toBe(won);
    expect(extra).toEqual({});
    expect(parseUiState(toUiState(prefs, extra)).prefs.tradesMinWon).toBe(won);
  }

  for (const [legacy, won] of [["all", 0], ["30m", 30_000_000], ["100m", 100_000_000]] as const) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", tradesMinAmount: legacy });
    expect(prefs.tradesMinWon).toBe(won);
    expect(extra).toEqual({});
    expect(toUiState(prefs, extra)).not.toHaveProperty("tradesMinAmount");
  }
  expect(warn).not.toHaveBeenCalled();

  for (const bad of [-1, 5_000_000, 12.5, "50m", null]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", tradesMinWon: bad });
    expect(prefs.tradesMinWon).toBe(0);
    expect(extra).toEqual({});
  }
  expect(parseUiState({ lastLayoutId: null, theme: "dark", tradesMinAmount: "50m" }).prefs.tradesMinWon).toBe(0);
  expect(warn).toHaveBeenCalledTimes(6);
});

test("주기 전환 날짜 유지는 없으면 경고 없이 꺼짐, 불리언이면 왕복하고 틀리면 꺼짐과 경고로 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.keepDateOnPeriodChange).toBe(false);
  expect(warn).not.toHaveBeenCalled();

  const on = parseUiState({ lastLayoutId: null, theme: "dark", keepDateOnPeriodChange: true });
  expect(on.prefs.keepDateOnPeriodChange).toBe(true);
  expect(on.extra).toEqual({});
  expect(parseUiState(toUiState(on.prefs, on.extra)).prefs.keepDateOnPeriodChange).toBe(true);

  const off = parseUiState({ lastLayoutId: null, theme: "dark", keepDateOnPeriodChange: false });
  expect(off.prefs.keepDateOnPeriodChange).toBe(false);
  expect(toUiState(off.prefs, off.extra)).toMatchObject({ keepDateOnPeriodChange: false });
  expect(warn).not.toHaveBeenCalled();

  for (const bad of ["yes", 1, null, {}]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", keepDateOnPeriodChange: bad });
    expect(prefs.keepDateOnPeriodChange).toBe(false);
    expect(extra).toEqual({});
  }
  expect(warn).toHaveBeenCalledTimes(4);
});

test("전역 십자선 연동은 없으면 경고 없이 켜짐·모든 차트이고 유효한 값은 왕복하며 틀린 값은 기본값과 경고로 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.crosshairSync).toEqual({ enabled: true, scope: "all" });
  expect(warn).not.toHaveBeenCalled();

  for (const value of [
    { enabled: true, scope: "all" },
    { enabled: true, scope: "symbol" },
    { enabled: false, scope: "link" },
  ] as const) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", crosshairSync: value });
    expect(prefs.crosshairSync).toEqual(value);
    expect(extra).toEqual({});
    expect(parseUiState(toUiState(prefs, extra)).prefs.crosshairSync).toEqual(value);
  }
  expect(warn).not.toHaveBeenCalled();

  for (const bad of [null, true, "all", { enabled: "yes", scope: "all" }, { enabled: true, scope: "group" }]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", crosshairSync: bad });
    expect(prefs.crosshairSync).toEqual({ enabled: true, scope: "all" });
    expect(extra).toEqual({});
  }
  expect(warn).toHaveBeenCalledTimes(5);
});

test("화면 안내 상태는 키가 없으면 done으로 읽고 pending·done은 extra에 보존돼 왕복한다", () => {
  const withoutKey = parseUiState({ lastLayoutId: "L1", theme: "dark", future: 7 });
  expect(readCoachState(withoutKey.extra)).toBe("done");
  expect(withoutKey.extra).toEqual({ future: 7 });

  const pendingExtra = withCoachState(withoutKey.extra, "pending");
  expect(readCoachState(pendingExtra)).toBe("pending");
  expect(pendingExtra).toEqual({ future: 7, coach: "pending" });
  expect(toUiState(withoutKey.prefs, pendingExtra)).toMatchObject({ future: 7, coach: "pending" });

  const reparsed = parseUiState(toUiState(withoutKey.prefs, pendingExtra));
  expect(readCoachState(reparsed.extra)).toBe("pending");
  expect(reparsed.extra).toEqual({ future: 7, coach: "pending" });

  const doneExtra = withCoachState(reparsed.extra, "done");
  expect(readCoachState(doneExtra)).toBe("done");
  expect(doneExtra).toEqual({ future: 7, coach: "done" });
  expect(withCoachState(doneExtra, "done")).toBe(doneExtra);
});

test("재생 시각 뒤 봉 표시는 없으면 경고 없이 dim, dim·hide는 extra로 새지 않고 왕복하며 틀린 값은 기본값과 경고로 연다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.replayFutureBars).toBe("dim");
  expect(warn).not.toHaveBeenCalled();

  for (const mode of ["dim", "hide"] as const) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", replayFutureBars: mode });
    expect(prefs.replayFutureBars).toBe(mode);
    expect(extra).toEqual({});
    expect(parseUiState(toUiState(prefs, extra)).prefs.replayFutureBars).toBe(mode);
  }
  expect(warn).not.toHaveBeenCalled();

  for (const bad of ["show", true, 1, null]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", replayFutureBars: bad });
    expect(prefs.replayFutureBars).toBe("dim");
    expect(extra).toEqual({});
  }
  expect(warn).toHaveBeenCalledTimes(4);
});

test("고래 기준 금액은 여섯 금액만 받고 없거나 틀리면 5천만원이다", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(parseUiState({ lastLayoutId: null, theme: "dark" }).prefs.whaleMinWon).toBe(50_000_000);
  for (const won of [10_000_000, 30_000_000, 50_000_000, 100_000_000, 300_000_000, 500_000_000]) {
    const { prefs, extra } = parseUiState({ lastLayoutId: null, theme: "dark", whaleMinWon: won });
    expect(parseUiState(toUiState(prefs, extra)).prefs.whaleMinWon).toBe(won);
  }
  expect(warn).not.toHaveBeenCalled();
  for (const bad of [0, 20_000_000, "50000000", null]) {
    expect(parseUiState({ lastLayoutId: null, theme: "dark", whaleMinWon: bad }).prefs.whaleMinWon).toBe(50_000_000);
  }
  expect(warn).toHaveBeenCalledTimes(4);
});
