// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

test("호버 차트가 상단 바 봉 주기와 단축키 대상이 되고 비차트 창 터치 시 활성 차트로 돌아온다", () => {
  renderHarness();
  const periodGroup = screen.getByRole("group", { name: "봉 주기" });
  expect(screen.queryByRole("group", { name: "차트 개별 설정" })).toBeNull();
  const minuteBtn = within(periodGroup).getByRole("button", { name: "분봉" });
  const dayBtn = within(periodGroup).getByRole("button", { name: "일" });
  const weekBtn = within(periodGroup).getByRole("button", { name: "주" });
  const monthBtn = within(periodGroup).getByRole("button", { name: "월" });

  expect(dayBtn.getAttribute("aria-pressed")).toBe("true");
  expect(minuteBtn.getAttribute("aria-pressed")).toBe("false");

  act(() => useSelectionStore.getState().setHoveredCell(CELL_2));

  expect(minuteBtn.getAttribute("aria-pressed")).toBe("true");
  expect(minuteBtn.getAttribute("data-value")).toBe("15m");
  expect(dayBtn.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("button", { name: "종목·지표·명령 찾기" }).textContent).toContain("005930");

  fireEvent.click(weekBtn);
  expect(periodOf(CELL_2)).toBe("W");
  expect(periodOf(CELL_1)).toBe("D");
  expect(useSelectionStore.getState().activeCell).toBe(CELL_1);
  expect(weekBtn.getAttribute("aria-pressed")).toBe("true");

  fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
  expect(periodOf(CELL_2)).toBe("M");
  expect(periodOf(CELL_1)).toBe("D");
  expect(monthBtn.getAttribute("aria-pressed")).toBe("true");

  fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
  expect(periodOf(CELL_2)).toBe("W");
  expect(periodOf(CELL_1)).toBe("D");

  fireEvent.keyDown(window, { key: "5", code: "Digit5" });
  expect(periodOf(CELL_2)).toBe("5m");
  expect(periodOf(CELL_1)).toBe("D");
  expect(minuteBtn.getAttribute("data-value")).toBe("5m");

  act(() => touchWindow(WATCHLIST));
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
  expect(dayBtn.getAttribute("aria-pressed")).toBe("true");
  expect(minuteBtn.getAttribute("aria-pressed")).toBe("false");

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
