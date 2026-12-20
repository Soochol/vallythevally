// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import type { Period } from "../../api/generated/Period";
import { DEFAULT_DAY_LEVELS } from "../../chart/dayLevels";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsSections } from "./ChartSettingsDialog";

const CELL = DEFAULT_LAYOUT.windows[0]!.id;
const currentCell = () => chartWindow(useLayoutStore.getState().layout, CELL);

function renderChartSettings(period: Period) {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setPeriod(CELL, period);
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
}

beforeEach(installDomShims);
resetDomAfterEach();

describe("DayLevelsSection in ChartSettingsDialog", () => {
  test("minute chart renders 7 level rows, enables controls on toggle, edits style via ColorTable/Select, resets and applies to all", () => {
    const { container } = renderChartSettings("1m");

    expect(container.querySelector(".cs-pane-desc")?.textContent).toContain("당일·전일 가격선");
    expect(screen.getByText("당일")).toBeTruthy();
    expect(screen.getByText("전일")).toBeTruthy();
    expect(screen.getByText("기준가: 전 거래일 KRX 정규장 종가(15:30)")).toBeTruthy();

    const todayHighSwitch = screen.getByRole("switch", { name: "당일 고 선" });
    const colorBtn = screen.getByRole<HTMLButtonElement>("button", { name: "당일 고 색" });
    const widthBtn = screen.getByRole<HTMLButtonElement>("combobox", { name: "당일 고 굵기" });
    const dashBtn = screen.getByRole<HTMLButtonElement>("combobox", { name: "당일 고 모양" });
    const resetBtn = screen.getByRole<HTMLButtonElement>("button", { name: "기본값 복원" });
    const barsTab = screen.getByRole("tab", { name: "봉 · 선" });

    expect(todayHighSwitch.getAttribute("aria-checked")).toBe("false");
    expect(colorBtn.disabled).toBe(true);
    expect(widthBtn.disabled).toBe(true);
    expect(dashBtn.disabled).toBe(true);
    expect(resetBtn.disabled).toBe(true);
    expect(barsTab.getAttribute("data-modified")).toBeNull();

    fireEvent.click(todayHighSwitch);
    expect(currentCell().chartSettings.dayLevels.lines.todayHigh.on).toBe(true);
    expect(colorBtn.disabled).toBe(false);
    expect(widthBtn.disabled).toBe(false);
    expect(dashBtn.disabled).toBe(false);
    expect(resetBtn.disabled).toBe(false);
    expect(barsTab.getAttribute("data-modified")).toBe("true");

    fireEvent.click(colorBtn);
    const colorDialog = screen.getByRole("dialog", { name: "당일 고 색" });
    expect(colorDialog.querySelector(".pop-frame")).not.toBeNull();
    const orangeSwatch = within(colorDialog).getByRole("button", { name: /^주황/ });
    fireEvent.click(orangeSwatch);
    expect(currentCell().chartSettings.dayLevels.lines.todayHigh.color).toBe("pal-orange-base");
    expect(colorBtn.textContent).toContain("주황");

    fireEvent.click(widthBtn);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "2px" }));
    expect(currentCell().chartSettings.dayLevels.lines.todayHigh.width).toBe(2);

    fireEvent.click(dashBtn);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "파선" }));
    expect(currentCell().chartSettings.dayLevels.lines.todayHigh.dash).toBe("dashed");

    fireEvent.click(screen.getByRole("switch", { name: /가격축에 값 표시/ }));
    fireEvent.click(screen.getByRole("switch", { name: /선까지 축에 맞춤/ }));
    expect(currentCell().chartSettings.dayLevels.showAxisLabels).toBe(true);
    expect(currentCell().chartSettings.dayLevels.fitToScale).toBe(true);

    const secondCell = useLayoutStore.getState().addChart(CELL, null)!;
    useLayoutStore.getState().setPeriod(secondCell, "15m");
    fireEvent.click(screen.getByRole("button", { name: "분봉에 모두 적용" }));
    expect(chartWindow(useLayoutStore.getState().layout, secondCell).chartSettings.dayLevels).toEqual(
      currentCell().chartSettings.dayLevels,
    );
    expect(resetBtn.disabled).toBe(true);

    act(() => {
      useUiStore.getState().setChartPeriodTemplate("minute", undefined);
    });
    expect(resetBtn.disabled).toBe(false);
    fireEvent.click(resetBtn);
    expect(currentCell().chartSettings.dayLevels).toEqual(DEFAULT_DAY_LEVELS);
    expect(resetBtn.disabled).toBe(true);
  });

  test.each(["D", "W", "M", "Q", "Y"] as const)("non-minute period %s hides DayLevelsSection and description suffix", (period) => {
    const { container } = renderChartSettings(period);
    expect(container.querySelector(".cs-pane-desc")?.textContent).not.toContain("당일·전일 가격선");
    expect(screen.queryByText("기준가: 전 거래일 KRX 정규장 종가(15:30)")).toBeNull();
    expect(screen.queryByRole("switch", { name: "당일 시 선" })).toBeNull();

    useLayoutStore.getState().setDayLevels(CELL, {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
    });
    expect(screen.getByRole("tab", { name: "봉 · 선" }).getAttribute("data-modified")).toBeNull();
  });
});
