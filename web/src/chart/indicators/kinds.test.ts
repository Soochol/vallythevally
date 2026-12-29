import { expect, test } from "vitest";
import { normalizeHex, PALETTE_TOKENS } from "../../lib/colors";
import { applyPrimaryColor, colorsFrom, editablePartsOf, firstUnusedColor, INDICATOR_COLORS, indicatorCssColor, initialColorsFor, isDashedIndicatorColor, isFinancial, isFlow, isForeignFlow, isIndicatorColor, isInstitutionFlow, isInvestorFlow, isMicro, isProgramFlow, isQuote, isQuoteDepth, isQuoteRatio, isQuoteTotals, isTechnical, isThemeColorToken, isTickCvd, KIND_ORDER, KINDS, lineColor, colorLine, partColor, partsOf, placementsOf, setPartColor, shownColor, specLines, specName, nameParts, VOLUME_PROFILE_BINS_MAX, VOLUME_PROFILE_BINS_MIN, VOLUME_PROFILE_VA_MAX, VOLUME_PROFILE_VA_MIN } from "./kinds";
import { validateNonTechnicalSpec } from "./validate";

test("기본값은 backend.md §9.5 표를 따른다", () => {
  expect(KIND_ORDER.map((k) => KINDS[k].defaults)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "bollinger", period: 20, k: 2 },
    { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
    { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null },
    { kind: "volumeProfile", mode: "vrvp", bins: 32, showDelta: true, valueAreaPct: 70 },
    { kind: "volume", maPeriod: 20 },
    { kind: "tradedValue", maPeriod: 20 },
    { kind: "rsi", period: 14, signal: null },
    { kind: "macd", fast: 12, slow: 26, signal: 9 },
    { kind: "stochSlow", k: 5, d: 3, smooth: 3 },
    { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: true },
    { kind: "tapeVelocity", metric: "tps", showStrength: true },
    { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
    { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
    { kind: "foreignFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" },
    { kind: "institutionFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" },
    { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true },
    { kind: "quoteRatio", view: "area" },
    { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, dynamicContrast: true },
    { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
    ...["revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio"].map((kind) => ({ kind })),
  ]);
  expect(KIND_ORDER.filter((k) => KINDS[k].place === "price")).toEqual(["ma", "bollinger", "ichimoku", "anchoredVwap", "volumeProfile", "quoteDepth", "freshWall"]);
});

test("이름에 설정값을 붙인다", () => {
  expect(specName({ kind: "ma", method: "ema", period: 60 })).toBe("이동평균 지수 60");
  expect(specName({ kind: "bollinger", period: 20, k: 2 })).toBe("볼린저 밴드 20 2");
  expect(specName({ kind: "rsi", period: 14, signal: 9 })).toBe("RSI 14 9");
});

test("거래량은 막대 말고 이동평균 선이 색을 고른다", () => {
  const vol = { kind: "volume", maPeriod: 20 } as const;
  expect(specLines(vol)).toEqual(["volume", "ma"]);
  expect(colorLine(vol)).toBe(1);
  expect(colorLine({ kind: "volume", maPeriod: null })).toBeNull();
  expect(colorsFrom(vol, "ind-3")).toEqual(["ind-2", "ind-3"]);
  expect(shownColor(vol, colorsFrom(vol, "ind-3"))).toBe("ind-3");
});

test("안 쓴 첫 색, 선이 늘어나면 대표 색에서 이어 칠한다", () => {
  expect(firstUnusedColor(["ind-1", "ind-3"])).toBe("ind-2");
  expect(firstUnusedColor(["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"])).toBe("ind-6");
  expect(firstUnusedColor(["ind-1", "ind-2", "ind-3", "ind-4", "ind-5", "ind-6", "ind-7", "ind-8"])).toBe("ind-9");
  expect(firstUnusedColor(["ind-1", "ind-2", "ind-3", "ind-4", "ind-5", "ind-6", "ind-7", "ind-8", "ind-9", "ind-10", "ind-11", "ind-12"])).toBe("ind-13");
  expect(
    firstUnusedColor([
      "ind-1", "ind-2", "ind-3", "ind-4", "ind-5", "ind-6", "ind-7", "ind-8", "ind-9", "ind-10", "ind-11", "ind-12",
      "ind-13", "ind-14", "ind-15", "ind-16", "ind-17", "ind-18", "ind-19", "ind-20", "ind-21", "ind-22", "ind-23", "ind-24",
    ]),
  ).toBe("#FFA3AB");
  const rsi = { kind: "rsi", period: 14, signal: 9 } as const;
  const ichimoku = { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 } as const;
  expect(lineColor(rsi, ["ind-8"], 1)).toBe("ind-1");
  expect(colorsFrom(ichimoku, "ind-6")).toEqual(["ind-6", "ind-7", "ind-8", "ind-1", "ind-2"]);
  expect(lineColor(rsi, ["ind-16"], 1)).toBe("ind-9");
  expect(colorsFrom({ kind: "volume", maPeriod: 20 }, "ind-9")).toEqual(["ind-16", "ind-9"]);
  expect(lineColor(rsi, ["ind-24"], 1)).toBe("ind-17");
  expect(colorsFrom(ichimoku, "ind-22")).toEqual(["ind-22", "ind-23", "ind-24", "ind-17", "ind-18"]);
  expect(colorsFrom({ kind: "volume", maPeriod: 20 }, "ind-17")).toEqual(["ind-24", "ind-17"]);
  for (const token of INDICATOR_COLORS.slice(0, 16)) expect(isDashedIndicatorColor(token)).toBe(false);
  for (const token of INDICATOR_COLORS.slice(16)) expect(isDashedIndicatorColor(token)).toBe(true);
  expect(isDashedIndicatorColor(normalizeHex("#FEC1A6")!)).toBe(false);
  expect(isDashedIndicatorColor("up")).toBe(false);
  expect(isDashedIndicatorColor("down")).toBe(false);
});

test("총잔량은 호가지표이고 잔량 단위와 호가비 켜짐으로 시작해 차이 면 하나를 아래 패널에 그린다", () => {
  const spec = KINDS.quoteTotals.defaults;
  expect(KINDS.quoteTotals.label).toBe("총잔량");
  expect(spec).toEqual({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true });
  expect(specName({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true })).toBe("총잔량");
  expect(specName({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true })).toBe("총잔량 금액");
  expect(specLines(spec)).toEqual(["quoteBid"]);
  expect(colorLine(spec)).toBeNull();
  expect(specLines({ ...spec, view: "split" })).toEqual(["quoteAsk", "quoteBid"]);
  expect(specLines({ ...spec, view: "split", showAsk: false })).toEqual(["quoteBid"]);
  expect(specLines({ ...spec, view: "split", showBid: false })).toEqual(["quoteAsk"]);
  expect(KINDS.quoteTotals.fields).toEqual([
    { key: "view", label: "그래프", type: "choice", layout: "grid", options: [["net", "차이 (면)"], ["netLine", "차이 (라인)"], ["split", "매도·매수 따로"]] },
    { key: "showAsk", label: "매도 총잔량", type: "flag", visibleWhen: { key: "view", oneOf: ["split"] } },
    { key: "showBid", label: "매수 총잔량", type: "flag", visibleWhen: { key: "view", oneOf: ["split"] } },
    {
      key: "unit",
      label: "표시 단위",
      type: "choice",
      layout: "grid",
      options: [
        ["shares", "잔량", "주"],
        ["won", "금액", "억 원"],
      ],
    },
    { key: "showRatio", label: "호가비 함께 보기", type: "flag", visibleWhen: { key: "view", oneOf: ["net", "netLine"] } },
  ]);
  expect(placementsOf("quoteTotals")).toEqual(["panel"]);
  expect([isQuote(spec), isTechnical(spec), isFinancial(spec)]).toEqual([true, false, false]);
  expect([isQuote({ kind: "dps" }), isTechnical({ kind: "dps" }), isTechnical({ kind: "volume", maPeriod: null })]).toEqual([false, false, true]);
});

test("호가비는 아래 패널의 호가지표이고 매도·매수 우위 색 두 개를 선언한다", () => {
  const spec = KINDS.quoteRatio.defaults;
  expect(KINDS.quoteRatio.label).toBe("호가비");
  expect(spec).toEqual({ kind: "quoteRatio", view: "area" });
  expect(specName(spec)).toBe("호가비");
  expect(specLines(spec)).toEqual(["quoteRatio"]);
  expect(colorLine(spec)).toBeNull();
  expect(KINDS.quoteRatio.fields).toEqual([{ key: "view", label: "그래프", type: "choice", options: [["area", "면"], ["line", "라인"]] }]);
  expect(placementsOf("quoteRatio")).toEqual(["panel"]);
  expect([isQuote(spec), isQuoteRatio(spec), isQuoteTotals(spec), isTechnical(spec)]).toEqual([true, true, false, false]);
  expect(editablePartsOf(spec).map((part) => [part.id, part.label, part.defaultColor])).toEqual([
    ["ask", "매도 많음 색", "down"],
    ["bid", "매수 많음 색", "up"],
  ]);
  expect(initialColorsFor(spec, "ind-2")).toEqual(["down", "up"]);
  expect(partColor(spec, [], "ask")).toBe("down");
  expect(partColor(spec, [], "bid")).toBe("up");
  expect(setPartColor(spec, [], "ask", "ind-4")).toEqual(["ind-4", "up"]);
});

test("히트맵은 가격 패널의 호가지표이고 매도·매수 부품 색을 레지스트리에 선언한다", () => {
  const spec = KINDS.quoteDepth.defaults;
  expect(KINDS.quoteDepth.label).toBe("호가 잔량 히트맵");
  expect(specName(spec)).toBe("호가 잔량 히트맵");
  expect(spec).toEqual({ kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, dynamicContrast: true });
  expect(specLines(spec)).toEqual([]);
  expect(colorLine(spec)).toBeNull();
  expect(placementsOf("quoteDepth")).toEqual(["price"]);
  expect([isQuote(spec), isQuoteDepth(spec), isQuoteTotals(spec), isTechnical(spec)]).toEqual([true, true, false, false]);
  expect([isQuoteDepth({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true }), isQuoteTotals({ kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true })]).toEqual([false, true]);
  expect(KINDS.quoteDepth.fields.map((field) => [field.key, field.label, field.type])).toEqual([
    ["source", "잔량 기준", "choice"],
    ["topLevels", "가격대 수", "optionalInt"],
    ["maxOpacity", "최대 불투명도", "percent"],
    ["dynamicContrast", "동적 대비 (Log + p95)", "flag"],
    ["aboveBars", "봉 앞에 그리기", "flag"],
  ]);
  expect(editablePartsOf(spec).map((part) => [part.id, part.label, part.defaultColor])).toEqual([
    ["ask", "매도 색", "down"],
    ["bid", "매수 색", "up"],
  ]);
  expect(initialColorsFor(spec, "ind-2")).toEqual(["down", "up"]);
  expect(partColor(spec, [], "ask")).toBe("down");
  expect(partColor(spec, [], "bid")).toBe("up");
  expect(setPartColor(spec, [], "ask", "ind-4")).toEqual(["ind-4", "up"]);
  expect(KINDS.quoteDepth.fields[0]).toMatchObject({ options: [["priceMax", "가격대마다 최댓값"], ["peak", "총잔량 최대 순간"], ["close", "종가 호가"]] });
});

test("계층별 CVD와 프로그램 수급은 아래 패널의 미세 수급 지표다", () => {
  const cvd = KINDS.tickCvd.defaults;
  expect(KINDS.tickCvd.label).toBe("계층별 CVD");
  expect(specName(cvd)).toBe("계층별 CVD");
  expect(specLines(cvd)).toEqual(["cvdWhale", "cvdRetail"]);
  expect(specLines({ kind: "tickCvd", showWhale: true, showLarge: true, showMid: true, showRetail: true })).toEqual([
    "cvdWhale",
    "cvdLarge",
    "cvdMid",
    "cvdRetail",
  ]);
  expect(placementsOf("tickCvd")).toEqual(["panel"]);
  expect([isMicro(cvd), isTickCvd(cvd), isProgramFlow(cvd), isTechnical(cvd)]).toEqual([true, true, false, false]);

  const prog = KINDS.programFlow.defaults;
  expect(KINDS.programFlow.label).toBe("프로그램 수급");
  expect(specName(prog)).toBe("프로그램 수급");
  for (const displayMode of ["histogram", "line", "both"] as const) expect(specLines({ ...prog, displayMode })).toEqual(["flowCum"]);
  expect(specLines({ ...prog, showShare: true })).toEqual(["flowCum", "programShare"]);
  expect(specLines({ ...prog, view: "line" })).toEqual(["flowCum"]);
  expect(specLines({ ...prog, view: "oscillator" })).toEqual(["flowBar"]);
  expect(specLines({ ...prog, view: "lineOscillator", showShare: true })).toEqual(["flowBar", "flowCum", "programShare"]);
  expect(specName({ ...prog, view: "oscillator" })).toBe("프로그램 봉별 순매수");
  for (const view of ["area", "line", "oscillator", "lineOscillator"] as const) {
    expect(partColor({ ...prog, view, showShare: true }, ["ind-4", "ind-7"], "programShare")).toBe("ind-7");
    expect(shownColor({ ...prog, view, showShare: true }, ["ind-4", "ind-7"])).toBe("ind-7");
  }
  expect(KINDS.programFlow.fields.map((field) => field.key)).toEqual(["view", "unit", "showShare"]);
  expect(colorLine(prog)).toBeNull();
  expect(colorLine({ ...prog, showShare: true })).toBe(1);
  expect(placementsOf("programFlow")).toEqual(["panel"]);
  expect([isMicro(prog), isFlow(prog), isProgramFlow(prog), isInvestorFlow(prog), isTechnical(prog)]).toEqual([true, true, true, false, false]);

  const foreign = KINDS.foreignFlow.defaults;
  const inst = KINDS.institutionFlow.defaults;
  expect(KINDS.foreignFlow.label).toBe("외국인 순매수");
  expect(KINDS.institutionFlow.label).toBe("기관 순매수");
  expect(specLines(foreign)).toEqual(["flowBar"]);
  expect(specLines({ ...inst, view: "lineOscillator" })).toEqual(["flowBar", "flowCum"]);
  const broker = KINDS.foreignBrokerFlow.defaults;
  expect(specLines(broker)).toEqual(["foreignBrokerBar", "foreignBrokerCum"]);
  for (const view of ["area", "line"] as const) {
    expect(specLines({ ...foreign, view })).toEqual(["flowCum"]);
    expect(specLines({ ...broker, view })).toEqual(["foreignBrokerCum"]);
  }
  expect([foreign, inst, broker].map(colorLine)).toEqual([null, null, null]);
  expect([foreign, inst, broker].map((spec) => KINDS[spec.kind].fields.map((field) => field.key))).toEqual([["view", "unit"], ["view", "unit"], ["source", "view"]]);
  expect([isInvestorFlow(foreign), isForeignFlow(foreign), isInstitutionFlow(foreign), isFlow(foreign), isTechnical(foreign), isMicro(foreign)]).toEqual([true, true, false, true, false, false]);
  expect([isInvestorFlow(inst), isInstitutionFlow(inst), isForeignFlow(inst), isFlow(inst), isTechnical(inst)]).toEqual([true, true, false, true, false]);
});

test("이름 끝의 숫자 설정값은 필드 순서의 토큰으로 나누고, 숫자로 끝나지 않는 이름은 그대로 둔다", () => {
  expect(nameParts({ kind: "ma", method: "sma", period: 20 })).toEqual({ head: "이동평균", tokens: [{ key: "period", text: "20" }] });
  expect(nameParts({ kind: "bollinger", period: 20, k: 2 })).toEqual({ head: "볼린저 밴드", tokens: [{ key: "period", text: "20" }, { key: "k", text: "2" }] });
  expect(nameParts({ kind: "rsi", period: 14, signal: null })).toEqual({ head: "RSI", tokens: [{ key: "period", text: "14" }] });
  expect(nameParts({ kind: "rsi", period: 14, signal: 9 }).tokens.map((token) => token.key)).toEqual(["period", "signal"]);
  expect(nameParts({ kind: "volume", maPeriod: 20 })).toEqual({ head: "거래량", tokens: [] });
  expect(nameParts({ kind: "revenue" })).toEqual({ head: "매출액", tokens: [] });
});

test("새 호가 벽은 가격 위 띠이고 기준창·양쪽 표시·불투명도를 고른다", () => {
  expect(KINDS.freshWall.label).toBe("새 호가 벽");
  expect(placementsOf("freshWall")).toEqual(["price"]);
  expect(specLines(KINDS.freshWall.defaults)).toEqual([]);
  expect(specName(KINDS.freshWall.defaults)).toBe("새 호가 벽 10");
  expect(KINDS.freshWall.fields.map((field) => [field.key, field.label, field.type])).toEqual([
    ["display", "표시 방식", "choice"],
    ["windowMin", "기준창", "int"],
    ["showAsk", "매도벽 표시", "flag"],
    ["showBid", "매수벽 표시", "flag"],
    ["maxOpacity", "최대 불투명도", "percent"],
  ]);
  expect(KINDS.freshWall.fields[0]).toMatchObject({
    options: [["number", "숫자만"], ["line", "라인만"], ["both", "둘다"]],
  });
  expect(partsOf(KINDS.freshWall.defaults).map((part) => [part.id, part.defaultColor])).toEqual([["ask", "down"], ["bid", "up"]]);
});

test("매물대는 가격 위 primitive 오버레이이고 vpPoc 부품 색과 범위 검증을 갖는다", () => {
  const spec = KINDS.volumeProfile.defaults;
  expect(placementsOf("volumeProfile")).toEqual(["price"]);
  expect(specLines(spec)).toEqual([]);
  expect(colorLine(spec)).toBeNull();
  expect(editablePartsOf(spec).map((part) => [part.id, part.label, part.defaultColor])).toEqual([
    ["vpPoc", "POC · 매물대 색", "ind-2"],
  ]);
  expect(initialColorsFor(spec, "ind-2")).toEqual(["ind-2"]);
  expect(initialColorsFor(spec, "ind-3")).toEqual(["ind-3"]);
  expect(applyPrimaryColor(spec, ["ind-2"], "ind-5")).toEqual(["ind-5"]);
  expect(setPartColor(spec, [], "vpPoc", "ind-5")).toEqual(["ind-5"]);
  expect(validateNonTechnicalSpec(spec)).toEqual({ ok: true });
  expect(validateNonTechnicalSpec({ ...spec, bins: VOLUME_PROFILE_BINS_MIN - 1 }).ok).toBe(false);
  expect(validateNonTechnicalSpec({ ...spec, bins: VOLUME_PROFILE_BINS_MAX + 1 }).ok).toBe(false);
  expect(validateNonTechnicalSpec({ ...spec, valueAreaPct: VOLUME_PROFILE_VA_MIN - 1 }).ok).toBe(false);
  expect(validateNonTechnicalSpec({ ...spec, valueAreaPct: VOLUME_PROFILE_VA_MAX + 1 }).ok).toBe(false);
});

test("공용 테마 팔레트 pal-* 토큰은 지표 색으로 허용되고 실선이며 같은 줄 안에서 순환 파생된다", () => {
  for (const token of PALETTE_TOKENS) {
    expect(isThemeColorToken(token)).toBe(true);
    expect(isIndicatorColor(token)).toBe(true);
    expect(isDashedIndicatorColor(token)).toBe(false);
    expect(indicatorCssColor(token)).toBe(`var(--${token})`);
  }
  expect(isIndicatorColor("pal-red-bright")).toBe(false);
  expect(isIndicatorColor("pal-gray-0")).toBe(false);
  expect(isIndicatorColor("pal-gray-11")).toBe(false);

  const ichimoku = { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 } as const;
  expect(colorsFrom(ichimoku, "pal-blue-base")).toEqual([
    "pal-blue-base",
    "pal-purple-base",
    "pal-pink-base",
    "pal-red-base",
    "pal-orange-base",
  ]);
  expect(colorsFrom(ichimoku, "pal-pink-strong")).toEqual([
    "pal-pink-strong",
    "pal-red-strong",
    "pal-orange-strong",
    "pal-yellow-strong",
    "pal-lime-strong",
  ]);
  expect(colorsFrom(ichimoku, "pal-gray-8")).toEqual([
    "pal-gray-8",
    "pal-gray-9",
    "pal-gray-10",
    "pal-gray-1",
    "pal-gray-2",
  ]);
  expect(colorsFrom({ kind: "volume", maPeriod: 20 }, "pal-red-soft")).toEqual(["pal-pink-soft", "pal-red-soft"]);
  expect(colorsFrom({ kind: "volume", maPeriod: 20 }, "pal-gray-1")).toEqual(["pal-gray-10", "pal-gray-1"]);
});
