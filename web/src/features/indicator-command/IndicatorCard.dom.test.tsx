// @vitest-environment happy-dom
import { lineGroupsOf } from "../../chart/indicators/lineLook";
import { isLineSwitchField } from "../indicator-dialog/lineRows";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { editablePartsOf, KINDS, type IndicatorKind } from "../../chart/indicators/kinds";
import { clearSettingsHistory, undoChartSettings, watchChartSettings } from "../../chart/settingsHistory";
import { useCodePanel } from "../../stores/codePanel";
import { useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type LegendTarget } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useIndicatorGhost } from "./ghost";
import { IndicatorCard } from "./IndicatorCard";
import { openIndicatorBubble } from "./open";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

const removeEntry = vi.fn();

vi.mock("../../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/customIndicators")>()),
  removeEntry: (id: string) => removeEntry(id),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

const cellId = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const indicators = () => chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators;
const ofKind = (kind: string) => indicators().filter((item) => item.spec.kind === kind);
const addRsi = () => useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;

beforeEach(() => {
  installDomShims();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useSelectionStore.setState({ activeCell: cellId, dialog: null, chartPop: null, indicatorWindow: null });
  useIndicatorGhost.setState({ current: null });
});

resetDomAfterEach();

function renderPop(target: LegendTarget, rowId: string) {
  const onClose = vi.fn();
  const chart = (
    <section data-cell={cellId}>
      <div data-indicator-row={rowId}>
        <button type="button" data-indicator-edit={rowId}>이름</button>
        <button type="button" data-indicator-token="period">14</button>
      </div>
    </section>
  );
  const view = render(<>{chart}</>);
  view.rerender(<>{chart}<IndicatorCard cellId={cellId} target={target} onClose={onClose} /></>);
  return onClose;
}

test("이름의 카드에서 모양과 숫자를 바꾸고 처음 값으로 돌리며 코드를 연다", async () => {
  const id = addRsi();
  renderPop({ kind: "name", indicatorId: id }, id);
  const settings = screen.getByRole("region", { name: "RSI 14 설정" });
  expect(screen.queryByRole("button", { name: "설정 모두 보기" })).toBeNull();

  fireEvent.change(within(settings).getByLabelText("기간"), { target: { value: "20" } });
  await waitFor(() => expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 20 }));
  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  await waitFor(() => expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 14 }));

  fireEvent.click(screen.getByRole("button", { name: "코드 열기" }));
  expect(useCodePanel.getState().target).not.toBeNull();
  useCodePanel.getState().close();
});

test("이름의 카드에서 같은 지표를 하나 더 넣고 그 지표의 카드로 옮긴다", () => {
  const id = addRsi();
  renderPop({ kind: "name", indicatorId: id }, id);

  fireEvent.click(screen.getByRole("button", { name: "＋ 하나 더" }));
  expect(ofKind("rsi")).toHaveLength(2);
  const added = ofKind("rsi").find((item) => item.id !== id)!;
  expect(useSelectionStore.getState().chartPop).toEqual({ kind: "legend", cellId, target: { kind: "name", indicatorId: added.id } });
});

test("이동평균 카드는 선을 골라 고치고 기간 단추로 더하고 고른 선만 지운다", async () => {
  const line = ofKind("ma")[0]!;
  renderPop({ kind: "name", indicatorId: line.id }, line.id);
  const chooser = screen.getByRole("group", { name: "이동평균 기간" });
  const settings = () => screen.getByRole("region", { name: "이동평균 설정" });
  expect(within(chooser).getAllByRole("button", { pressed: false })).toHaveLength(4);
  expect(settings().getAttribute("data-ma-line")).toBe(line.id);

  fireEvent.click(within(chooser).getByRole("button", { name: "이동평균 60" }));
  const sixty = indicators().find((item) => item.spec.kind === "ma" && item.spec.period === 60)!;
  expect(settings().getAttribute("data-ma-line")).toBe(sixty.id);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "이동평균 60" }));
  fireEvent.change(within(settings()).getByRole("textbox", { name: "기간" }), { target: { value: "61" } });
  await waitFor(() => expect(indicators().find((item) => item.id === sixty.id)!.spec).toMatchObject({ period: 61 }));

  fireEvent.click(screen.getByRole("button", { name: "이동평균 240 추가" }));
  expect(ofKind("ma")).toHaveLength(6);
  expect(screen.getByRole("button", { name: "이동평균 240" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "이 선 지우기" }));
  expect(ofKind("ma")).toHaveLength(5);
  expect(ofKind("ma").some((item) => item.spec.kind === "ma" && item.spec.period === 240)).toBe(false);
});

test("처음 값으로는 지표의 기본값으로, 바꾸기 전으로는 카드를 열 때 값으로 돌린다", async () => {
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 30, signal: null }, { colors: ["ind-3"], width: 4 }, "panel")!;
  renderPop({ kind: "name", indicatorId: id }, id);
  expect(screen.queryByRole("button", { name: "바꾸기 전으로" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  await waitFor(() => expect(ofKind("rsi")[0]).toMatchObject({ spec: { period: 14 }, style: { width: 1 } }));

  fireEvent.click(screen.getByRole("button", { name: "바꾸기 전으로" }));
  await waitFor(() => expect(ofKind("rsi")[0]).toMatchObject({ spec: { period: 30 }, style: { width: 4 } }));
});

test("막대를 끄는 동안 저장은 그대로이고 이전 선만 겹치며 놓으면 한 번에 저장한다", async () => {
  const id = addRsi();
  renderPop({ kind: "name", indicatorId: id }, id);
  const slider = screen.getByRole("slider", { name: "기간 막대" });

  fireEvent.pointerDown(slider, { button: 0 });
  fireEvent.change(slider, { target: { value: "40" } });
  await waitFor(() => expect((screen.getByRole("textbox", { name: "기간" }) as HTMLInputElement).value).toBe("40"));
  expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 14 });
  expect(useIndicatorGhost.getState().current?.config.spec).toMatchObject({ period: 14 });

  fireEvent.pointerUp(window);
  await waitFor(() => expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 40 }));
  expect(useIndicatorGhost.getState().current).toBeNull();
});

test("−와 ＋는 한 칸씩 바꾸고 이전 선을 겹치며, 색과 굵기만 바꿀 때는 겹치지 않는다", async () => {
  const id = addRsi();
  renderPop({ kind: "name", indicatorId: id }, id);

  fireEvent.click(screen.getByRole("button", { name: "RSI 색·굵기·모양" }));
  fireEvent.click(screen.getByRole("button", { name: "3px" }));
  await waitFor(() => expect(ofKind("rsi")[0]!.style.lines?.rsi?.width).toBe(3));
  expect(useIndicatorGhost.getState().current).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "기간 늘리기" }));
  await waitFor(() => expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 15 }));
  expect(useIndicatorGhost.getState().current?.config.spec).toMatchObject({ period: 14 });
  fireEvent.click(screen.getByRole("button", { name: "기간 줄이기" }));
  await waitFor(() => expect(ofKind("rsi")[0]!.spec).toMatchObject({ period: 14 }));
});

const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };
const MINE: LibraryEntry = {
  id: "doc",
  name: "프로그램 힘",
  source: "",
  look: { plots: [], place: null },
  revision: 1,
  definition: {
    name: "프로그램 힘",
    source: "",
    params: [{ id: 0, name: "n", label: "기간", value: 20, low: 2, high: 200, step: null, at: SPAN }],
    plots: [{ label: "힘", shift: 0, ownScale: false, colored: false, scale: "other", tone: "none", view: "line", at: SPAN }],
    marks: [],
    fills: [],
    paints: [],
    numbers: [],
    symbols: [],
    alerts: [],
    frames: [],
    series: ["close"],
    place: "own",
    cloud: null, choices: [], unscreenable: null, dayOnly: null,
  },
};

test("내 지표 카드에서 고친 숫자와 모양은 이 차트의 설정에만 남고 처음 값으로와 지우기가 있다", () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "custom", indicatorId: "doc", params: {}, definition: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  renderPop({ kind: "name", indicatorId: id }, id);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "55" } });
  fireEvent.click(within(screen.getByRole("group", { name: "힘 그리기" })).getByRole("button", { name: "막대" }));
  expect(ofKind("custom")).toMatchObject([{ spec: { params: { n: 55 } }, style: { plots: { 힘: { view: "bar" } } } }]);
  expect(useCustomIndicators.getState().entries).toEqual([MINE]);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "999" } });
  expect(screen.getByRole("alert").textContent).toBe("2~200 사이여야 합니다.");
  expect(ofKind("custom")[0]!.spec).toMatchObject({ params: { n: 55 } });

  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  expect(ofKind("custom")[0]!.spec).toMatchObject({ params: {} });

  fireEvent.click(screen.getByRole("button", { name: "코드 열기" }));
  expect(useCodePanel.getState().target).toEqual({ kind: "mine", indicatorId: "doc", configId: id, chart: cellId, beside: cellId });
  useCodePanel.getState().close();

  fireEvent.click(screen.getByRole("button", { name: "지우기" }));
  expect(removeEntry).toHaveBeenCalledWith("doc");
  useCustomIndicators.setState({ status: "loading", entries: [] });
});

test("값의 카드는 그 입력 칸에 초점을 둔다", async () => {
  const id = addRsi();
  renderPop({ kind: "value", indicatorId: id, field: "period" }, id);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("기간")));
});

test("데스크톱에서 범례 클릭은 작은 카드를 열고, 같은 것을 다시 누르면 닫는다", () => {
  const id = addRsi();
  const anchor = document.createElement("button");

  openIndicatorBubble(cellId, id, anchor, null);
  expect(useSelectionStore.getState().chartPop).toEqual({ kind: "legend", cellId, target: { kind: "name", indicatorId: id } });

  openIndicatorBubble(cellId, id, anchor, "period");
  expect(useSelectionStore.getState().chartPop).toEqual({ kind: "legend", cellId, target: { kind: "value", indicatorId: id, field: "period" } });
  expect(useSelectionStore.getState().indicatorWindow).toBeNull();

  openIndicatorBubble(cellId, id, anchor, "period");
  expect(useSelectionStore.getState().chartPop).toBeNull();
});

test("모바일 폭에서는 범례 클릭이 하단 시트용 chartPop을 연다", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.includes("width >="),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const id = addRsi();
  const anchor = document.createElement("button");

  openIndicatorBubble(cellId, id, anchor, "period");
  expect(useSelectionStore.getState().indicatorWindow).toBeNull();
  expect(useSelectionStore.getState().chartPop).toEqual({ kind: "indicator", cellId, indicatorId: id, field: "period", anchor });
});

test("바깥에서 되돌리면 카드의 초안도 맞춰져 다음 편집에 취소한 값이 되살아나지 않는다", async () => {
  clearSettingsHistory();
  let now = 1_000;
  const stop = watchChartSettings(() => {
    now += 1_000;
    return now;
  });
  try {
    const id = addRsi();
    renderPop({ kind: "name", indicatorId: id }, id);
    const periodInput = screen.getByLabelText("기간") as HTMLInputElement;
    fireEvent.change(periodInput, { target: { value: "20" } });
    await waitFor(() => expect(ofKind("rsi")[0]!.spec).toEqual({ kind: "rsi", period: 20, signal: null }));

    act(() => {
      expect(undoChartSettings({ kind: "chart", cellId })).toBe(true);
    });
    await waitFor(() => expect(periodInput.value).toBe("14"));

    fireEvent.click(screen.getByRole("button", { name: "RSI 색·굵기·모양" }));
    fireEvent.click(screen.getByRole("button", { name: "3px" }));
    await waitFor(() => {
      expect(ofKind("rsi")[0]!.spec).toEqual({ kind: "rsi", period: 14, signal: null });
      expect(ofKind("rsi")[0]!.style.lines?.rsi?.width).toBe(3);
    });
  } finally {
    stop();
    clearSettingsHistory();
  }
});

const BUILTIN_KINDS = (Object.keys(KINDS) as IndicatorKind[]).filter((kind) => kind !== "custom");

test.each(BUILTIN_KINDS)("%s 카드는 그 지표의 모든 설정값과 부분 색을 담는다", (kind) => {
  const spec = KINDS[kind].defaults;
  const id = useLayoutStore.getState().addIndicator(cellId, spec, { colors: ["ind-1"], width: 1 }, KINDS[kind].place === "price" ? "price" : "panel")
    ?? indicators().find((item) => item.spec.kind === kind)!.id;
  renderPop({ kind: "name", indicatorId: id }, id);
  const card = within(screen.getByRole("dialog"));

  const lines = lineGroupsOf(kind);
  for (const field of KINDS[kind].fields) {
    if (isLineSwitchField(field.key)) {
      expect(card.queryByRole("switch", { name: "±1σ / ±2σ 밴드" }), field.key).toBeNull();
    } else if (field.type === "flag") {
      const shown = !field.visibleWhen || field.visibleWhen.oneOf.includes(String((spec as unknown as Record<string, unknown>)[field.visibleWhen.key]));
      expect(card.queryAllByRole("switch", { name: field.label }), field.key).toHaveLength(shown ? 1 : 0);
    } else if (field.type === "choice" || field.type === "method") {
      expect(card.getByRole("group", { name: field.label }), field.key).toBeTruthy();
    } else if (field.type === "percent") {
      expect(card.getByRole("slider", { name: field.label }), field.key).toBeTruthy();
    } else {
      expect(card.getByRole("textbox", { name: field.label }), field.key).toBeTruthy();
      expect(card.getByRole("button", { name: `${field.label} 늘리기` }), field.key).toBeTruthy();
      if (field.type === "optionalInt" && lines.length > 0) expect(card.queryByRole("switch", { name: field.toggle }), field.key).toBeNull();
      else if (field.type === "optionalInt") expect(card.getByRole("switch", { name: field.toggle }), field.key).toBeTruthy();
      else expect(card.getByRole("slider", { name: `${field.label} 막대` }), field.key).toBeTruthy();
    }
  }
  for (const { label } of lines) expect(card.getByRole("switch", { name: label }), label).toBeTruthy();
  if (lines.length === 0) for (const part of editablePartsOf(spec)) expect(card.getByRole("button", { name: `${part.label.replace(/ 색$/, "")} 색` }), part.id).toBeTruthy();
  expect(card.getByRole("button", { name: "처음 값으로" })).toBeTruthy();
});

test("이동평균 카드에서 자주 쓰는 기간을 누르면 고른 선의 기간이 바뀐다", async () => {
  const line = ofKind("ma")[0]!;
  renderPop({ kind: "name", indicatorId: line.id }, line.id);
  const count = ofKind("ma").length;
  fireEvent.click(within(screen.getByRole("group", { name: "자주 쓰는 기간" })).getByRole("button", { name: "120" }));
  await waitFor(() => expect(indicators().find((item) => item.id === line.id)!.spec).toMatchObject({ period: 120 }));
  expect(ofKind("ma")).toHaveLength(count);
});

test("내 지표 카드에서 배경·봉 색·숫자를 이름으로 숨기고 색을 고르고 처음 색으로 되돌린다", () => {
  const painting: LibraryEntry = {
    ...MINE,
    definition: {
      ...MINE.definition!,
      paints: [{ label: "과열", kind: "background", at: SPAN }, { label: "급증", kind: "bar_color", at: SPAN }],
      numbers: [{ label: "돌파가", side: "above", at: SPAN }],
    },
  };
  useCustomIndicators.setState({ status: "ready", entries: [painting] });
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "custom", indicatorId: "doc", params: {}, definition: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  renderPop({ kind: "name", indicatorId: id }, id);
  const looks = () => ofKind("custom")[0]!.style.plots;
  const section = (name: string) => within(screen.getByRole("region", { name }));

  expect(section("배경 과열").queryByRole("button", { name: "처음 색으로" })).toBeNull();
  expect(section("배경 과열").queryByRole("button", { name: "한 가지 색 고르기" })).toBeNull();
  fireEvent.click(within(screen.getByRole("group", { name: "급증 보기" })).getByRole("button", { name: "숨김" }));
  expect(looks()).toEqual({ 급증: { view: "hidden" } });

  fireEvent.click(section("숫자 돌파가").getByRole("button", { name: "한 가지 색 고르기" }));
  expect(looks()).toMatchObject({ 돌파가: { color: expect.stringMatching(/^ind-/) } });
  fireEvent.click(section("숫자 돌파가").getByRole("button", { name: "글자 색 따르기" }));
  expect(looks()).toMatchObject({ 돌파가: {} });
  expect(looks()!["돌파가"]).not.toHaveProperty("color");
  useCustomIndicators.setState({ status: "loading", entries: [] });
});
