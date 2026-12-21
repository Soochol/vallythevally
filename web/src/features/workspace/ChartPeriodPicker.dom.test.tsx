// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { chartWindow, chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartPeriodPicker, NO_MINUTE_BARS_NOTE } from "./ChartPeriodPicker";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");

const NO_MINUTE_SOURCE: MarketSourceStatus = {
  broker: "kis",
  keyId: null,
  alias: null,
  state: "connected",
  problem: null,
  step: null,
  retryAt: null,
  features: ["dayBars"],
  feedBroker: null,
};

function seedTwoCharts(period1: "D" | "3m" = "D", period2: "D" | "15m" = "15m") {
  const baseChart = chartWindows(DEFAULT_LAYOUT)[0]!;
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { ...baseChart, id: CELL_1, symbol: "005930", period: period1 },
      { ...baseChart, id: CELL_2, symbol: "000660", period: period2 },
    ],
  });
}

const periodOf = (id: typeof CELL_1) => chartWindow(useLayoutStore.getState().layout, id).period;

beforeEach(() => {
  installDomShims();
  useKiwoomLinkStore.setState({ source: null });
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, lastMinute: "5m" }, {});
  seedTwoCharts();
});

afterEach(() => {
  useKiwoomLinkStore.setState({ source: null });
});

resetDomAfterEach();

describe("ChartPeriodPicker", () => {
  test("달력 봉 차트에서도 분 버튼은 마지막 분봉 값과 화살표를 유지하고 누르면 마지막 분봉으로 즉시 전환한다", () => {
    render(<ChartPeriodPicker cellId={CELL_1} display="expanded" />);
    const group = screen.getByRole("group", { name: "봉 주기" });
    const minuteBtn = within(group).getByRole("button", { name: "분봉" });
    expect(minuteBtn.textContent).toBe("5분");
    expect(minuteBtn.querySelector("svg")).not.toBeNull();
    expect(minuteBtn.classList.contains("chart-period-minute")).toBe(true);
    expect(minuteBtn.getAttribute("aria-pressed")).toBe("false");
    expect(minuteBtn.getAttribute("data-value")).toBe("");
    expect(within(group).getByRole("button", { name: "일" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "분기" }).classList.contains("chart-period-wide")).toBe(true);

    fireEvent.click(minuteBtn);
    expect(periodOf(CELL_1)).toBe("5m");
    expect(screen.queryByRole("menu", { name: "분봉" })).toBeNull();
  });

  test("분봉 차트에서는 현재 분봉 값과 펼침 화살표를 표시하고 누르면 9개 분봉 메뉴를 연다", () => {
    seedTwoCharts("3m", "D");
    render(<ChartPeriodPicker cellId={CELL_1} display="expanded" />);
    const minuteBtn = screen.getByRole("button", { name: "분봉" });
    expect(minuteBtn.textContent).toBe("3분");
    expect(minuteBtn.querySelector("svg")).not.toBeNull();
    expect(minuteBtn.getAttribute("aria-pressed")).toBe("true");
    expect(minuteBtn.getAttribute("data-value")).toBe("3m");

    fireEvent.click(minuteBtn);
    const menu = screen.getByRole("menu", { name: "분봉" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items).toHaveLength(9);
    expect(items.map((item) => item.getAttribute("data-option-value"))).toEqual([
      "1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m",
    ]);

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /15분/ }));
    expect(periodOf(CELL_1)).toBe("15m");
    expect(screen.queryByRole("menu", { name: "분봉" })).toBeNull();
  });

  test("compact 모드에서는 버튼 하나를 표시하고 누르면 분·일~년 14개 메뉴를 연다", () => {
    seedTwoCharts("3m", "D");
    render(<ChartPeriodPicker cellId={CELL_1} display="compact" />);
    const group = screen.getByRole("group", { name: "봉 주기" });
    expect(group.hasAttribute("data-compact")).toBe(true);
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    const trigger = within(group).getByRole("button", { name: "봉 주기 3분" });
    expect(trigger.textContent).toBe("3분");
    expect(trigger.querySelector("svg")).not.toBeNull();
    expect(trigger.getAttribute("data-value")).toBe("3m");

    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "봉 주기" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items).toHaveLength(14);
    expect(items.find((item) => item.getAttribute("data-option-value") === "3m")?.getAttribute("aria-checked")).toBe("true");
    expect(within(menu).getByRole("group", { name: "일~년" })).toBeTruthy();
    expect(within(menu).getByRole("menuitemradio", { name: "년" }).getAttribute("data-option-value")).toBe("Y");

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "주" }));
    expect(periodOf(CELL_1)).toBe("W");
    expect(screen.queryByRole("menu", { name: "봉 주기" })).toBeNull();
    expect(within(group).getByRole("button", { name: "봉 주기 주" }).getAttribute("data-value")).toBe("W");
  });

  test("분봉을 주지 않는 시세 공급원에서는 펼침·접힘 모드 모두 분봉 선택을 막고 안내 문구를 보여 준다", () => {
    useKiwoomLinkStore.setState({ source: NO_MINUTE_SOURCE });

    const { rerender } = render(<ChartPeriodPicker cellId={CELL_1} display="expanded" />);
    const minuteBtn = screen.getByRole("button", { name: "분봉" });
    expect(minuteBtn.getAttribute("aria-disabled")).toBe("true");
    expect(minuteBtn.getAttribute("title")).toBe(NO_MINUTE_BARS_NOTE);

    fireEvent.click(minuteBtn);
    const minuteMenu = screen.getByRole("menu", { name: "분봉" });
    expect(within(minuteMenu).getByRole("note").textContent).toBe(NO_MINUTE_BARS_NOTE);
    const minuteItems = within(minuteMenu).getAllByRole("menuitemradio");
    expect(minuteItems.every((item) => item.getAttribute("aria-disabled") === "true")).toBe(true);
    fireEvent.click(minuteItems[0]!);
    expect(periodOf(CELL_1)).toBe("D");

    rerender(<ChartPeriodPicker cellId={CELL_1} display="compact" />);
    expect(screen.queryByRole("menu", { name: "분봉" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "봉 주기 일" }));
    const allMenu = screen.getByRole("menu", { name: "봉 주기" });
    expect(within(allMenu).getByRole("note").textContent).toBe(NO_MINUTE_BARS_NOTE);
    const allItems = within(allMenu).getAllByRole("menuitemradio");
    const disabledMinutes = allItems.slice(0, 9);
    expect(disabledMinutes.every((item) => item.getAttribute("aria-disabled") === "true")).toBe(true);
    fireEvent.click(disabledMinutes[1]!);
    expect(periodOf(CELL_1)).toBe("D");

    fireEvent.click(within(allMenu).getByRole("menuitemradio", { name: "월" }));
    expect(periodOf(CELL_1)).toBe("M");
  });

  test("차트 2의 봉 주기 버튼을 누르면 차트 2가 활성 칸이 되고 차트 2만 바뀌며 차트 1은 그대로 둔다", () => {
    useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: null });
    render(
      <>
        <div data-testid="chart-1"><ChartPeriodPicker cellId={CELL_1} display="expanded" /></div>
        <div data-testid="chart-2"><ChartPeriodPicker cellId={CELL_2} display="expanded" /></div>
      </>,
    );
    fireEvent.click(within(screen.getByTestId("chart-2")).getByRole("button", { name: "주" }));
    expect(periodOf(CELL_2)).toBe("W");
    expect(periodOf(CELL_1)).toBe("D");
    expect(useSelectionStore.getState().activeCell).toBe(CELL_2);
  });

  test("접힌 2줄 메뉴에서 위아래 화살표는 분봉 줄과 일~년 줄 사이를 오간다", () => {
    render(<ChartPeriodPicker cellId={CELL_1} display="compact" />);
    fireEvent.click(screen.getByRole("button", { name: "봉 주기 일" }));
    const menu = screen.getByRole("menu", { name: "봉 주기" });
    const min3 = within(menu).getByRole("menuitemradio", { name: "3분" });
    const week = within(menu).getByRole("menuitemradio", { name: "주" });
    min3.focus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(week);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(min3);
  });
});
