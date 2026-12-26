// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { clearSettingsHistory, undoChartSettings, watchChartSettings } from "../../chart/settingsHistory";
import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type LegendTarget } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { LegendPopover } from "./LegendPopover";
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
  view.rerender(<>{chart}<LegendPopover cellId={cellId} target={target} onClose={onClose} /></>);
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
  expect(useCustomIndicatorPanel.getState().target).not.toBeNull();
  useCustomIndicatorPanel.getState().close();
});

test("이름의 카드에서 같은 지표를 하나 더 넣고 그 지표의 카드로 옮긴다", () => {
  const id = addRsi();
  renderPop({ kind: "name", indicatorId: id }, id);

  fireEvent.click(screen.getByRole("button", { name: "＋ 하나 더" }));
  expect(ofKind("rsi")).toHaveLength(2);
  const added = ofKind("rsi").find((item) => item.id !== id)!;
  expect(useSelectionStore.getState().chartPop).toEqual({ kind: "legend", cellId, target: { kind: "name", indicatorId: added.id } });
});

test("이동평균 카드는 선을 고치고 더하는 기간 단추를 그대로 가진다", () => {
  const line = ofKind("ma")[0]!;
  renderPop({ kind: "name", indicatorId: line.id }, line.id);
  const settings = screen.getByRole("region", { name: "이동평균 설정" });
  expect(settings.querySelectorAll("[data-ma-line]")).toHaveLength(5);
  fireEvent.click(within(settings).getByRole("button", { name: "이동평균 240" }));
  expect(ofKind("ma")).toHaveLength(6);
  expect(screen.getByRole("button", { name: "끄기" })).toBeTruthy();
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
    frames: [],
    series: ["close"],
    place: "own",
    cloud: null,
  },
};

test("내 지표 카드에서 고친 숫자와 모양은 이 차트의 설정에만 남고 처음 값으로와 지우기가 있다", () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "custom", indicatorId: "doc", params: {}, definition: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  renderPop({ kind: "name", indicatorId: id }, id);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "55" } });
  fireEvent.click(within(screen.getByRole("group", { name: "힘 모양" })).getByRole("button", { name: "막대" }));
  expect(ofKind("custom")).toMatchObject([{ spec: { params: { n: 55 } }, style: { plots: { 힘: { view: "bar" } } } }]);
  expect(useCustomIndicators.getState().entries).toEqual([MINE]);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "999" } });
  expect(screen.getByRole("alert").textContent).toBe("2~200 사이여야 합니다.");
  expect(ofKind("custom")[0]!.spec).toMatchObject({ params: { n: 55 } });

  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  expect(ofKind("custom")[0]!.spec).toMatchObject({ params: {} });

  fireEvent.click(screen.getByRole("button", { name: "코드 열기" }));
  expect(useCustomIndicatorPanel.getState().target).toEqual({ kind: "mine", indicatorId: "doc", configId: id, cellId });
  useCustomIndicatorPanel.getState().close();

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

    fireEvent.click(screen.getByRole("button", { name: "3" }));
    await waitFor(() => {
      expect(ofKind("rsi")[0]!.spec).toEqual({ kind: "rsi", period: 14, signal: null });
      expect(ofKind("rsi")[0]!.style.width).toBe(3);
    });
  } finally {
    stop();
    clearSettingsHistory();
  }
});
