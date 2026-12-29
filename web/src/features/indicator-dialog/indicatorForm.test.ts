import { expect, test } from "vitest";
import type { IndicatorSpec } from "../../api/generated/IndicatorSpec";
import { colorsFrom, isFinancial, isFinancialBar, isViewedFlow, isQuote, isVolumeProfile, KIND_ORDER, KINDS, validateNonTechnicalSpec } from "../../chart/indicators/kinds";
import type { HexColor } from "../../lib/colors";
import { addIndicator, SAVED_CHART_BASE_SETTINGS, type IndicatorConfig } from "../../chart/settings";
import {
  canOverlayPrice,
  checkForm,
  draftStyle,
  formFromSpec,
  hasBarOpacity,
  hasColor,
  hasOverlayHeight,
  indicatorPeriodNotice,
  nextColor,
  panelLabel,
  placeErrors,
  primaryLabel,
  type SpecForm,
  startDraft,
  type Validate,
} from "./indicatorForm";

const pass: Validate = () => ({ ok: true });
const edit = (form: SpecForm, text: Record<string, string>, enabled: Record<string, boolean> = {}): SpecForm => ({
  ...form,
  text: { ...form.text, ...text },
  enabled: { ...form.enabled, ...enabled },
});
const specOf = (form: SpecForm) => checkForm(form, pass).spec;

test("종류마다 기본값을 입력으로 바꿨다가 그대로 읽는다", () => {
  for (const kind of KIND_ORDER) expect(specOf(formFromSpec(KINDS[kind].defaults))).toEqual(KINDS[kind].defaults);
  const specs: IndicatorSpec[] = [
    { kind: "ma", method: "ema", period: 60 },
    { kind: "bollinger", period: 10, k: 2.5 },
    { kind: "ichimoku", conversion: 7, base: 22, spanB: 44, displacement: 22 },
    { kind: "volume", maPeriod: null },
    { kind: "rsi", period: 9, signal: 6 },
    { kind: "macd", fast: 5, slow: 35, signal: 5 },
    { kind: "stochSlow", k: 14, d: 3, smooth: 3 },
  ];
  for (const spec of specs) expect(specOf(formFromSpec(spec))).toEqual(spec);
});

test("꺼진 선택 칸은 null이고, 켜면 보이던 값을 쓴다", () => {
  const volume = formFromSpec({ kind: "volume", maPeriod: null });
  expect(volume).toEqual({ kind: "volume", text: { maPeriod: "20" }, enabled: { maPeriod: false } });
  expect(specOf(edit(volume, {}, { maPeriod: true }))).toEqual({ kind: "volume", maPeriod: 20 });

  const rsi = formFromSpec(KINDS.rsi.defaults);
  expect(rsi.enabled.signal).toBe(false);
  expect(specOf(edit(rsi, {}, { signal: true }))).toEqual({ kind: "rsi", period: 14, signal: 9 });
  expect(specOf(edit(rsi, { signal: "엉망" }))).toEqual({ kind: "rsi", period: 14, signal: null });
});

test("친 글자를 읽는다: 앞뒤 공백, 계산 방식, 실수", () => {
  const ma = formFromSpec(KINDS.ma.defaults);
  expect(specOf(edit(ma, { period: " 120 ", method: "ema" }))).toEqual({ kind: "ma", method: "ema", period: 120 });
  expect(specOf(edit(formFromSpec(KINDS.bollinger.defaults), { k: "1.5" }))).toEqual({ kind: "bollinger", period: 20, k: 1.5 });
});

test("정수 칸의 소수·빈칸·음수·글자, 켠 선택 칸의 빈칸은 wasm에 보내기 전에 막는다", () => {
  let called = 0;
  const spy: Validate = () => (called++, { ok: true });
  const ma = formFromSpec(KINDS.ma.defaults);
  for (const bad of ["2.5", "", "-3", "abc", "1e2"]) {
    expect(checkForm(edit(ma, { period: bad }), spy)).toEqual({
      ok: false,
      spec: null,
      errors: [{ field: "period", message: "1 이상의 정수여야 합니다." }],
    });
  }
  const volumeOn = edit(formFromSpec(KINDS.volume.defaults), { maPeriod: "" });
  expect(checkForm(volumeOn, spy).errors).toEqual([{ field: "maPeriod", message: "1 이상의 정수여야 합니다." }]);
  for (const bad of ["", "x", "1e400"]) {
    expect(checkForm(edit(formFromSpec(KINDS.bollinger.defaults), { k: bad }), spy).errors).toEqual([{ field: "k", message: "숫자여야 합니다." }]);
  }
  expect(called).toBe(0);
});

test("검사기가 없으면 통과시키지 않고, 검사기의 오류를 그대로 돌려준다", () => {
  const macd = formFromSpec(KINDS.macd.defaults);
  expect(checkForm(macd, null)).toEqual({ ok: false, spec: KINDS.macd.defaults, errors: [] });
  const errors = [{ field: "slow", message: "fast보다 커야 합니다." }];
  expect(checkForm(macd, () => ({ ok: false, errors }))).toEqual({ ok: false, spec: KINDS.macd.defaults, errors });
  expect(checkForm(macd, pass)).toEqual({ ok: true, spec: KINDS.macd.defaults, errors: [] });
});

test("입력칸과 맞지 않는 오류는 설정 묶음 맨 아래로 간다", () => {
  const placed = placeErrors("macd", [
    { field: "slow", message: "fast보다 커야 합니다." },
    { field: "slow", message: "1 이상이어야 합니다." },
    { field: "", message: "지표 설정을 읽을 수 없습니다: 65536" },
    { field: "period", message: "MACD에는 없는 칸" },
  ]);
  expect(placed).toEqual({
    byField: { slow: ["fast보다 커야 합니다.", "1 이상이어야 합니다."] },
    rest: ["지표 설정을 읽을 수 없습니다: 65536", "MACD에는 없는 칸"],
  });
});

test("색 견본은 색을 고를 선이 있을 때만 보인다", () => {
  const volume = formFromSpec(KINDS.volume.defaults);
  expect(hasColor(volume)).toBe(true);
  expect(hasColor(edit(volume, {}, { maPeriod: false }))).toBe(false);
  expect(hasColor(edit(volume, { maPeriod: "" }))).toBe(true);
  const foreign = formFromSpec(KINDS.foreignFlow.defaults);
  expect(hasColor(foreign)).toBe(false);
  expect(hasColor(edit(foreign, { view: "line" }))).toBe(false);
  expect(hasColor(edit(foreign, { view: "lineOscillator" }))).toBe(false);
  const prog = formFromSpec(KINDS.programFlow.defaults);
  expect(hasColor(prog)).toBe(false);
  expect(hasColor(edit(prog, { showShare: "true" }))).toBe(true);
  expect(hasColor(formFromSpec(KINDS.volumeProfile.defaults))).toBe(false);
  for (const kind of KIND_ORDER.filter((k) => { const spec = KINDS[k].defaults; return k !== "volume" && !isQuote(spec) && !isViewedFlow(spec) && !isVolumeProfile(spec) && !(isFinancial(spec) && isFinancialBar(spec.kind)); })) expect(hasColor(formFromSpec(KINDS[kind].defaults))).toBe(true);
});

test("주 버튼은 무엇이 추가될지를 말하고, 편집이면 변경 적용이다", () => {
  expect(primaryLabel(false, "ma", { kind: "ma", method: "sma", period: 20 })).toBe("이동평균 20 추가");
  expect(primaryLabel(false, "rsi", { kind: "rsi", period: 14, signal: 9 })).toBe("RSI 14 9 추가");
  expect(primaryLabel(false, "macd", null)).toBe("MACD 추가");
  expect(primaryLabel(true, "ma", { kind: "ma", method: "sma", period: 20 })).toBe("변경 적용");
});

test("패널 이름은 가격 패널이거나 지표 패널 순서다", () => {
  let n = 0;
  const id = () => `id-${++n}`;
  const style: IndicatorConfig["style"] = { colors: ["ind-2"], width: 1 };
  const withRsi = addIndicator(SAVED_CHART_BASE_SETTINGS, { kind: "rsi", period: 14, signal: null }, style, id).settings;
  const withMa = addIndicator(withRsi, { kind: "ma", method: "sma", period: 5 }, style, id).settings;
  expect(withMa.indicators.map((i) => panelLabel(withMa.panels, i.panel))).toEqual([
    "지표 패널 1",
    "가격 패널",
    "가격 패널",
    "가격 패널",
    "가격 패널",
    "지표 패널 2",
    "가격 패널",
  ]);
});

test("편집은 그 지표의 설정과 모양으로, 추가는 기본값과 자동 색으로 시작한다", () => {
  const editing: IndicatorConfig = {
    id: "x",
    spec: { kind: "volume", maPeriod: 60 },
    panel: "p",
    visible: true,
    style: { colors: ["ind-2", "ind-4"], width: 2 },
  };
  expect(startDraft(editing, "ma")).toEqual({ form: { kind: "volume", text: { maPeriod: "60" }, enabled: { maPeriod: true } }, colors: ["ind-2", "ind-4"], width: 2, placement: "panel", barOpacity: 0.38, overlayHeight: 0.2 });
  expect(startDraft({ ...editing, panel: "price", style: { ...editing.style, barOpacity: 0.8, overlayHeight: 0.35 } }, "volume")).toMatchObject({ placement: "price", barOpacity: 0.8, overlayHeight: 0.35 });
  expect(startDraft(null, "macd")).toEqual({ form: formFromSpec(KINDS.macd.defaults), colors: [], width: 1, placement: "panel", barOpacity: 0.38 });
  expect(startDraft(null, "quoteRatio")).toEqual({ form: formFromSpec(KINDS.quoteRatio.defaults), colors: [], width: 2, placement: "panel", barOpacity: 0.38 });
  expect(startDraft(null, "ma")).toMatchObject({ placement: "price" });
});

test("막대 불투명도는 거래량·거래대금과 수급 막대 스타일에만 담고, 겹치기와 겹치기 높이는 거래량·거래대금만 고를 수 있다", () => {
  const volume = { ...startDraft(null, "volume"), barOpacity: 0.55 };
  expect(hasOverlayHeight(volume)).toBe(false);
  expect(draftStyle(volume, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1, barOpacity: 0.55 });
  const overlaidVolume = { ...volume, placement: "price" as const, overlayHeight: 0.35 };
  expect(hasOverlayHeight(overlaidVolume)).toBe(true);
  expect(draftStyle(overlaidVolume, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1, barOpacity: 0.55, overlayHeight: 0.35 });
  expect(hasOverlayHeight(startDraft(null, "ma"))).toBe(false);
  expect(draftStyle({ ...startDraft(null, "ma"), overlayHeight: 0.4 }, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1 });
  expect(draftStyle({ ...startDraft(null, "macd"), barOpacity: 0.55 }, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1 });
  const foreignDraft = startDraft(null, "foreignFlow");
  expect(foreignDraft.barOpacity).toBe(0.72);
  expect(draftStyle(foreignDraft, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1, barOpacity: 0.72 });
  expect(hasBarOpacity(foreignDraft.form)).toBe(true);
  expect(hasBarOpacity(edit(foreignDraft.form, { view: "line" }))).toBe(false);
  expect(hasBarOpacity(edit(foreignDraft.form, { view: "lineOscillator" }))).toBe(true);
  expect(draftStyle({ ...foreignDraft, form: edit(foreignDraft.form, { view: "line" }) }, ["ind-1"])).toEqual({ colors: ["ind-1"], width: 1 });
  expect(KIND_ORDER.filter(canOverlayPrice)).toEqual(["volume", "tradedValue"]);
  expect(KIND_ORDER.filter(hasBarOpacity)).toEqual(["volume", "tradedValue", "tapeVelocity", "foreignBrokerFlow", "foreignFlow", "institutionFlow"]);
});

test("새 지표의 색은 이 칸에서 아직 쓰지 않은 첫 색이다", () => {
  expect(nextColor(SAVED_CHART_BASE_SETTINGS.indicators)).toBe("ind-5");
  const withMa = addIndicator(SAVED_CHART_BASE_SETTINGS, { kind: "ma", method: "sma", period: 5 }, { colors: ["ind-5"], width: 1 }).settings;
  expect(nextColor(withMa.indicators)).toBe("ind-6");
});

test("테마 색과 공용 팔레트 토큰은 토큰 그대로, 직접 고른 색은 HEX 그대로 초안과 저장 색이 된다", () => {
  const ma = { kind: "ma", method: "sma", period: 20 } as const;
  const config = (colors: IndicatorConfig["style"]["colors"]): IndicatorConfig => ({ id: "x", spec: ma, panel: "price", visible: true, style: { colors, width: 1 } });
  expect(startDraft(config(["ind-3"]), "ma").colors).toEqual(["ind-3"]);
  expect(startDraft(config(["pal-teal-base"]), "ma").colors).toEqual(["pal-teal-base"]);
  expect(startDraft(config(["pal-gray-3"]), "ma").colors).toEqual(["pal-gray-3"]);
  expect(startDraft(config(["#4A7FE0" as HexColor]), "ma").colors).toEqual(["#4A7FE0"]);
  expect(colorsFrom(ma, "ind-3")).toEqual(["ind-3"]);
  expect(colorsFrom(ma, "pal-teal-base")).toEqual(["pal-teal-base"]);
  expect(colorsFrom(ma, "pal-gray-3")).toEqual(["pal-gray-3"]);
  expect(colorsFrom(ma, "#4A7FE0" as HexColor)).toEqual(["#4A7FE0"]);
});

test("히트맵 설정 양식은 값을 그대로 오간다", () => {
  const spec = { kind: "quoteDepth", source: "close", topLevels: 5, maxOpacity: 0.35, aboveBars: true, dynamicContrast: true } as const;
  const form = formFromSpec(spec);
  expect(form.text).toMatchObject({ source: "close", topLevels: "5", maxOpacity: "35", dynamicContrast: "true", aboveBars: "true" });
  expect(form.enabled).toEqual({ topLevels: true });
  expect(checkForm(form, null).spec).toEqual(spec);
  const off = { ...form, enabled: { topLevels: false } };
  expect(checkForm(off, null).spec).toMatchObject({ topLevels: null });
  expect(checkForm({ ...form, text: { ...form.text, topLevels: "6" } }, null).errors.map((error) => error.field)).toEqual(["topLevels"]);
  expect(checkForm({ ...form, text: { ...form.text, maxOpacity: "101" } }, null).errors.map((error) => error.field)).toEqual(["maxOpacity"]);
  expect(checkForm({ ...form, text: { ...form.text, maxOpacity: "19" } }, null).errors.map((error) => error.field)).toEqual(["maxOpacity"]);
});

test("재무·호가·수급 지표만 주기 안내 문구를 돌려준다", () => {
  expect(indicatorPeriodNotice("revenue")).toContain("분기봉·연봉");
  expect(indicatorPeriodNotice("quoteTotals")).toContain("주식·ETF 분봉");
  expect(indicatorPeriodNotice("quoteRatio")).toContain("주식·ETF 분봉");
  expect(indicatorPeriodNotice("quoteDepth")).toContain("주식·ETF 분봉");
  expect(indicatorPeriodNotice("tickCvd")).toContain("주식·ETF 분봉");
  expect(indicatorPeriodNotice("programFlow")).toContain("주식·ETF 분봉");
  expect(indicatorPeriodNotice("programFlow")).toContain("일봉 이상");
  expect(indicatorPeriodNotice("programFlow")).toContain("일별 프로그램 매매");
  expect(indicatorPeriodNotice("foreignFlow")).toContain("일봉 이상");
  expect(indicatorPeriodNotice("institutionFlow")).toContain("일봉 이상");
  expect(indicatorPeriodNotice("ma")).toBeNull();
  expect(indicatorPeriodNotice("rsi")).toBeNull();
});

test("매물대 폼 검증은 범위 밖 bins·valueAreaPct에 필드 오류를 돌려준다", () => {
  const form = formFromSpec(KINDS.volumeProfile.defaults);
  expect(checkForm(edit(form, { bins: "2" }), validateNonTechnicalSpec)).toMatchObject({
    ok: false,
    errors: [{ field: "bins", message: "가격대 수는 4~200단 사이 정수입니다." }],
  });
  expect(checkForm(edit(form, { valueAreaPct: "5" }), validateNonTechnicalSpec)).toMatchObject({
    ok: false,
    errors: [{ field: "valueAreaPct", message: "가치영역은 10~100% 사이 정수입니다." }],
  });
});
