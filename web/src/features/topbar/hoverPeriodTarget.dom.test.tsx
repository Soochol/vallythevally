// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useAccountStore } from "../../stores/account";
import { resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { chartWindow, chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { registerPhoneSurface } from "../surface/surfacePort";
import { useHotkeys } from "../useHotkeys";
import { Topbar } from "./Topbar";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");
const WATCHLIST = windowId("watchlist");

function Harness() {
  useHotkeys(true);
  return <Topbar />;
}

function renderHarness() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  installDomShims();
  resetActiveWindow();
  const [, ...others] = DEFAULT_LAYOUT.windows;
  const baseChart = chartWindows(DEFAULT_LAYOUT)[0]!;
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { ...baseChart, id: CELL_1, symbol: "005930", period: "D" },
      { ...baseChart, id: CELL_2, symbol: "000660", period: "15m" },
      ...others,
    ],
  });
  useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: null, dialog: null, chartPop: null });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useAccountStore.setState({ status: { state: "local_only" } });
  useWizardStore.setState({ open: false });
});

resetDomAfterEach();

const periodOf = (id: typeof CELL_1) => chartWindow(useLayoutStore.getState().layout, id).period;

test("상단 바에는 봉 주기가 없고 거래소는 유지되며 단축키는 호버 차트를 가리키다 비차트 창 터치 시 활성 차트로 돌아온다", () => {
  renderHarness();
  expect(screen.queryByRole("group", { name: "봉 주기" })).toBeNull();
  expect(screen.queryByRole("group", { name: "차트 개별 설정" })).toBeNull();
  expect(screen.getByText("거래소")).toBeTruthy();

  act(() => useSelectionStore.getState().setHoveredCell(CELL_2));
  expect(screen.getByRole("button", { name: "종목·지표·명령 찾기" }).textContent).toContain("005930");

  fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
  expect(periodOf(CELL_2)).toBe("30m");
  expect(periodOf(CELL_1)).toBe("D");
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);

  fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
  expect(periodOf(CELL_2)).toBe("15m");
  expect(periodOf(CELL_1)).toBe("D");

  fireEvent.keyDown(window, { key: "5", code: "Digit5" });
  expect(periodOf(CELL_2)).toBe("5m");
  expect(periodOf(CELL_1)).toBe("D");

  act(() => touchWindow(WATCHLIST));
  expect(useSelectionStore.getState().hoveredCell).toBeNull();

  fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
  expect(periodOf(CELL_1)).toBe("W");
  expect(periodOf(CELL_2)).toBe("5m");
});

test("F31: 폰 비종목 탭(phoneChart 없음)에서는 차트 단축키가 기본 동작을 막지 않고 PC 레이아웃도 바꾸지 않는다", () => {
  renderHarness();
  const unregister = registerPhoneSurface({ openStock: () => {}, openScreener: () => {} });
  try {
    const beforePeriod = periodOf(CELL_1);
    const event = new KeyboardEvent("keydown", { key: "5", code: "Digit5", cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(periodOf(CELL_1)).toBe(beforePeriod);
  } finally {
    unregister();
  }
});
