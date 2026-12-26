// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsButton } from "../workspace/ChartSettingsButton";
import { IndicatorWindowSlot, loadIndicatorWindow } from "./IndicatorWindowSlot";
import { useIndicatorPreview } from "./preview";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

await loadIndicatorWindow();

const cellId = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const indicators = () => chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators;
const ofKind = (kind: string) => indicators().filter((item) => item.spec.kind === kind);
const maPeriods = () => ofKind("ma").map((item) => (item.spec.kind === "ma" ? item.spec.period : 0)).sort((a, b) => a - b);
const latestToast = () => useSelectionStore.getState().toasts.at(-1);
const previewSpec = () => {
  const preview = useIndicatorPreview.getState().current?.preview;
  return preview?.kind === "add" ? preview.spec : null;
};

beforeEach(() => {
  installDomShims();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useSelectionStore.setState({ activeCell: cellId, hoveredCell: null, dialog: null, chartPop: null, indicatorWindow: null, indicatorWindowTab: "indicators" });
  useSelectionStore.getState().clearToasts();
  useCustomIndicators.setState({ status: "ready", entries: [] });
});

resetDomAfterEach();

function renderHarness() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ChartSettingsButton cellId={cellId} />
      <section data-cell={cellId}>
        <canvas data-testid="chart-canvas" />
        <div data-testid="legend" />
      </section>
      <IndicatorWindowSlot cellId={cellId} />
    </QueryClientProvider>,
  );
}

const opener = () => screen.getByRole("button", { name: "지표·설정" });
const windowDialog = () => screen.queryByRole("dialog", { name: "지표와 차트 설정" });
const search = () => screen.getByRole("combobox", { name: "지표·비교 찾기" }) as HTMLInputElement;
const option = (name: string) => screen.getByRole("option", { name });
const open = () => fireEvent.click(opener());

function legendRow(indicatorId: string): HTMLElement {
  const row = document.createElement("div");
  row.dataset.indicatorRow = indicatorId;
  screen.getByTestId("legend").append(row);
  return row;
}

test("머리 단추가 창을 열고 닫으며 안을 누르면 그대로이고 바깥을 누르면 닫힌다", () => {
  renderHarness();
  expect(opener().textContent).toBe("지표·설정");

  open();
  expect(windowDialog()).toBeTruthy();
  expect(opener().getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(search());

  open();
  expect(windowDialog()).toBeNull();

  open();
  const press = (target: HTMLElement) => {
    const event = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  press(search());
  expect(windowDialog()).toBeTruthy();
  expect(press(screen.getByTestId("chart-canvas")).defaultPrevented).toBe(true);
  expect(windowDialog()).toBeNull();
});

test("Esc와 닫기는 창을 닫고 연 단추로 초점을 돌린다", () => {
  renderHarness();
  open();
  fireEvent.keyDown(search(), { key: "Escape" });
  expect(windowDialog()).toBeNull();
  expect(document.activeElement).toBe(opener());

  open();
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(windowDialog()).toBeNull();
  expect(document.activeElement).toBe(opener());
});

test("단축키로 연 창은 닫으면 열기 전에 있던 곳으로 초점을 돌린다", () => {
  renderHarness();
  const legend = screen.getByTestId("legend");
  legend.tabIndex = -1;
  legend.focus();
  act(() => useSelectionStore.getState().openIndicatorWindow(cellId));
  expect(windowDialog()).not.toBeNull();
  fireEvent.click(within(windowDialog()!).getByRole("button", { name: "닫기" }));
  expect(windowDialog()).toBeNull();
  expect(document.activeElement).toBe(legend);
});

test("방향키로 탭을 옮기고 다시 열면 마지막에 본 탭을 보인다", async () => {
  renderHarness();
  open();
  const indicatorTab = screen.getByRole("tab", { name: /^지표/ });
  indicatorTab.focus();
  fireEvent.keyDown(indicatorTab, { key: "ArrowRight" });
  const settingsTab = screen.getByRole("tab", { name: "차트 설정" });
  expect(settingsTab.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(settingsTab);
  expect(screen.getByRole("button", { name: "처음 값으로" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "가로 격자선" })).toBeTruthy();

  open();
  open();
  expect(screen.getByRole("tab", { name: "차트 설정" }).getAttribute("aria-selected")).toBe("true");
});

test("줄을 누르면 바로 넣고 창은 열린 채이며 되돌리기는 방금 넣은 것만 지운다", () => {
  renderHarness();
  open();
  const before = indicators().map((item) => item.id);
  expect(option("RSI").textContent).not.toContain("차트에 있음");

  fireEvent.click(option("RSI"));
  expect(ofKind("rsi")).toHaveLength(1);
  expect(windowDialog()).toBeTruthy();
  expect(option("RSI").textContent).toContain("차트에 있음");
  expect(latestToast()?.text).toBe("‘RSI 14’ 지표를 넣었습니다");
  expect(latestToast()?.undo?.available()).toBe(true);

  fireEvent.click(option("RSI"));
  expect(ofKind("rsi")).toHaveLength(2);
  expect(option("RSI").textContent).toContain("차트에 2개");

  const last = latestToast()!.undo!;
  act(() => last.run());
  expect(ofKind("rsi")).toHaveLength(1);
  expect(indicators().filter((item) => before.includes(item.id))).toHaveLength(before.length);
  expect(last.available()).toBe(false);
});

const notice = (text: string) => within(windowDialog()!).queryByText(text);
const undoButton = () => screen.queryByRole("button", { name: "되돌리기" });

test("바닥 줄에 넣었다고 알리고 그 되돌리기 단추는 방금 넣은 것만 지운다", () => {
  renderHarness();
  open();
  expect(undoButton()).toBeNull();
  fireEvent.click(option("RSI"));
  fireEvent.click(option("RSI"));
  expect(ofKind("rsi")).toHaveLength(2);
  const first = ofKind("rsi")[0]!.id;
  expect(notice("‘RSI 14’ 지표를 넣었습니다")).toBeTruthy();

  fireEvent.click(undoButton()!);
  expect(ofKind("rsi").map((item) => item.id)).toEqual([first]);
  expect(notice("‘RSI 14’ 지표를 넣었습니다")).toBeNull();
  expect(undoButton()).toBeNull();
  expect(document.activeElement).toBe(search());
});

test("넣은 것이 이미 없거나 이미 차트에 있으면 되돌리기 단추가 없다", () => {
  renderHarness();
  open();
  fireEvent.click(option("외국인 순매수"));
  expect(undoButton()).toBeTruthy();
  act(() => useLayoutStore.getState().removeIndicator(cellId, ofKind("foreignFlow")[0]!.id));
  expect(undoButton()).toBeNull();

  fireEvent.click(option("외국인 순매수"));
  fireEvent.click(option("외국인 순매수"));
  expect(notice("이미 차트에 있습니다")).toBeTruthy();
  expect(undoButton()).toBeNull();
});

test("바닥 알림은 다음 동작이나 6초 뒤에 사라지고 Ctrl+Z로 되돌려도 사라진다", () => {
  vi.useFakeTimers();
  try {
    renderHarness();
    open();
    const added = "‘RSI 14’ 지표를 넣었습니다";

    fireEvent.click(option("RSI"));
    fireEvent.change(search(), { target: { value: "r" } });
    expect(notice(added)).toBeNull();
    fireEvent.change(search(), { target: { value: "" } });

    fireEvent.click(option("RSI"));
    fireEvent.click(screen.getByRole("button", { name: "수급" }));
    expect(notice(added)).toBeNull();

    fireEvent.click(option("RSI"));
    act(() => { vi.advanceTimersByTime(5999); });
    expect(notice(added)).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(notice(added)).toBeNull();

    fireEvent.click(option("RSI"));
    const count = ofKind("rsi").length;
    act(() => { fireEvent.keyDown(search(), { key: "z", code: "KeyZ", ctrlKey: true }); });
    expect(ofKind("rsi")).toHaveLength(count - 1);
    expect(notice(added)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("내 지표 줄은 이름 옆에 설명 한 줄을 보인다", () => {
  useCustomIndicators.setState({ status: "ready", entries: [{ id: "mine-1", name: "거래량 힘", source: "", look: {}, revision: 1, description: "거래량이 붙은 오름만 더한다", definition: null }] as never });
  renderHarness();
  open();
  expect(within(option("거래량 힘")).getByText("거래량이 붙은 오름만 더한다")).toBeTruthy();
});

test("빈 찾기 칸의 Ctrl+Z는 방금 넣은 것을 되돌리고, 글자가 있으면 칸에 맡긴다", () => {
  renderHarness();
  open();
  fireEvent.click(option("RSI"));
  expect(ofKind("rsi")).toHaveLength(1);

  fireEvent.change(search(), { target: { value: "rsi" } });
  expect(fireEvent.keyDown(search(), { key: "z", code: "KeyZ", ctrlKey: true })).toBe(true);
  expect(ofKind("rsi")).toHaveLength(1);

  fireEvent.change(search(), { target: { value: "" } });
  expect(fireEvent.keyDown(search(), { key: "z", code: "KeyZ", ctrlKey: true })).toBe(false);
  expect(ofKind("rsi")).toHaveLength(0);
});

test("둘일 까닭이 없는 지표는 늘리지 않고 범례 줄을 1.6초 밝힌다", () => {
  vi.useFakeTimers();
  try {
    renderHarness();
    open();
    fireEvent.click(option("외국인 순매수"));
    const [added] = ofKind("foreignFlow");
    const row = legendRow(added!.id);

    fireEvent.click(option("외국인 순매수"));
    expect(ofKind("foreignFlow")).toHaveLength(1);
    expect(latestToast()?.text).toBe("이미 차트에 있습니다");
    expect(row.hasAttribute("data-flash")).toBe(true);

    act(() => { vi.advanceTimersByTime(1599); });
    expect(row.hasAttribute("data-flash")).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(row.hasAttribute("data-flash")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("숨긴 지표도 차트에 있는 것이다", () => {
  const id = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  useLayoutStore.getState().updateIndicator(cellId, id, { visible: false });
  renderHarness();
  open();
  expect(option("RSI").textContent).toContain("차트에 있음");
});

test("이동평균은 차트에 없는 기간으로 넣고, 적은 기간이 이미 있으면 늘리지 않는다", async () => {
  renderHarness();
  open();
  expect(maPeriods()).toEqual([5, 10, 20, 60, 120]);

  fireEvent.click(option("이동평균"));
  expect(maPeriods()).toEqual([5, 10, 20, 60, 120, 240]);
  fireEvent.click(option("이동평균"));
  expect(maPeriods()).toEqual([5, 10, 20, 30, 60, 120, 240]);
  fireEvent.click(option("이동평균"));
  expect(maPeriods()).toEqual([5, 10, 20, 30, 60, 120, 200, 240]);

  fireEvent.change(search(), { target: { value: "이평 45" } });
  await act(async () => {});
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(maPeriods()).toEqual([5, 10, 20, 30, 45, 60, 120, 200, 240]);
  expect(latestToast()?.text).toBe("‘이동평균 45’ 지표를 넣었습니다");
  expect(search().value).toBe("");

  const existing = ofKind("ma").find((item) => item.spec.kind === "ma" && item.spec.period === 45)!;
  const row = legendRow(existing.id);
  fireEvent.change(search(), { target: { value: "이평 45" } });
  await act(async () => {});
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(maPeriods()).toEqual([5, 10, 20, 30, 45, 60, 120, 200, 240]);
  expect(latestToast()?.text).toBe("이미 차트에 있습니다");
  expect(row.hasAttribute("data-flash")).toBe(true);
});

test("고른 줄은 차트에 미리 그리고 저장한 설정은 그대로이며, 벗어나거나 닫으면 사라진다", async () => {
  renderHarness();
  open();
  await act(async () => {});
  const saved = structuredClone(indicators());
  expect(previewSpec()).toBeNull();

  fireEvent.mouseMove(option("볼린저 밴드"));
  expect(previewSpec()?.kind).toBe("bollinger");
  expect(indicators()).toEqual(saved);
  fireEvent.mouseLeave(screen.getByRole("listbox", { name: "지표 종류" }).parentElement!);
  expect(previewSpec()).toBeNull();

  fireEvent.mouseMove(option("이동평균"));
  expect(previewSpec()).toMatchObject({ kind: "ma", period: 240 });

  fireEvent.keyDown(search(), { key: "ArrowDown" });
  expect(previewSpec()?.kind).toBe("bollinger");

  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(previewSpec()).toBeNull();
  expect(indicators()).toEqual(saved);
});

test("분류 열은 모든 지표를 한 번씩 담고 종목 비교는 그 자리에서 고른다", () => {
  renderHarness();
  open();
  const categories = within(screen.getByRole("navigation", { name: "분류" })).getAllByRole("button").map((button) => button.textContent);
  expect(categories).toEqual(["추세", "힘과 속도", "수급", "거래", "체결", "호가", "재무", "내 지표", "종목 비교"]);
  const list = screen.getByRole("listbox", { name: "지표 종류" });
  expect(within(list).getAllByRole("option")).toHaveLength(25);
  expect(within(list).queryByRole("checkbox")).toBeNull();
  expect(within(list).queryByRole("switch")).toBeNull();
  expect(within(list).queryByRole("img")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "종목 비교" }));
  expect(screen.getByRole("listbox", { name: "비교 종목" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "수급" }));
  expect(screen.getByRole("listbox", { name: "지표 종류" })).toBeTruthy();
});

test("새로 만들기는 코드 판에 새 지표를 넘기고 창은 닫힌다", () => {
  renderHarness();
  open();
  fireEvent.click(screen.getByRole("button", { name: "새로 만들기" }));
  expect(useCustomIndicatorPanel.getState().target).toEqual({ kind: "new", cellId });
  expect(windowDialog()).toBeNull();
  useCustomIndicatorPanel.getState().close();
});

test("카드가 열리면 창이 닫힌다", () => {
  renderHarness();
  open();
  act(() => useSelectionStore.getState().openChartPop({ kind: "legend", cellId, target: { kind: "name", indicatorId: indicators()[0]!.id } }));
  expect(windowDialog()).toBeNull();
});

test("찾는 말이 있어도 줄에서 마우스를 떼면 미리보기가 사라지고 다시 올리면 보인다", () => {
  renderHarness();
  open();
  fireEvent.change(search(), { target: { value: "볼린저" } });
  const row = option("볼린저 밴드");
  fireEvent.mouseMove(row);
  expect(previewSpec()?.kind).toBe("bollinger");
  fireEvent.mouseLeave(row.closest(".ind-find-scroll")!);
  expect(previewSpec()).toBeNull();
  fireEvent.mouseMove(row);
  expect(previewSpec()?.kind).toBe("bollinger");
});

test("범례가 꺼져 있으면 지표를 설정할 곳을 알리고 바로 켠다", () => {
  renderHarness();
  open();
  expect(screen.queryByRole("button", { name: "범례 켜기" })).toBeNull();
  act(() => useLayoutStore.getState().setShowLegend(cellId, false));
  expect(screen.getByText("범례가 꺼져 있어 가격 위 지표를 설정하거나 지울 수 없습니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "범례 켜기" }));
  expect(chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.showLegend).toBe(true);
  expect(screen.queryByRole("button", { name: "범례 켜기" })).toBeNull();
});
