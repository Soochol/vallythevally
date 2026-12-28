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
  test("분봉 차트에서 단추로 켠 선만 모양 단추를 보이고 모두 적용과 처음 값으로가 동작한다", () => {
    renderChartSettings("1m");
    const resetBtn = screen.getByRole<HTMLButtonElement>("button", { name: "처음 값으로" });
    const todayHigh = screen.getByRole("switch", { name: "당일 고 선" });
    expect(todayHigh.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("button", { name: "당일 고 색·굵기·모양" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "선 이름과 가격 표시" })).toBeNull();
    expect(resetBtn.disabled).toBe(true);

    fireEvent.click(todayHigh);
    expect(todayHigh.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "당일 고 색·굵기·모양" }));
    const dialog = within(screen.getByRole("dialog", { name: "당일 고 색·굵기·모양" }));
    fireEvent.click(dialog.getByRole("button", { name: /^주황/ }));
    fireEvent.click(dialog.getByRole("button", { name: "2px" }));
    fireEvent.click(dialog.getByRole("button", { name: "파선" }));
    expect(currentCell().chartSettings.dayLevels.lines.todayHigh).toEqual({ on: true, color: "pal-orange-base", width: 2, dash: "dashed" });

    fireEvent.click(screen.getByRole("switch", { name: "선 이름과 가격 표시" }));
    fireEvent.click(screen.getByRole("switch", { name: "화면 밖 선도 보이게" }));
    expect(currentCell().chartSettings.dayLevels).toMatchObject({ showAxisLabels: true, fitToScale: true });
    expect(screen.getByText("바꾼 것 3")).toBeTruthy();

    const secondCell = useLayoutStore.getState().addChart(CELL, null)!;
    useLayoutStore.getState().setPeriod(secondCell, "15m");
    fireEvent.click(screen.getByRole("button", { name: "모든 분봉에 적용" }));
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

  test.each(["D", "W", "M", "Q", "Y"] as const)("%s 차트는 당일·전일 선을 숨기고 바뀐 것으로 세지 않는다", (period) => {
    renderChartSettings(period);
    expect(screen.queryByRole("switch", { name: "당일 시 선" })).toBeNull();
    act(() => useLayoutStore.getState().setDayLevels(CELL, { ...DEFAULT_DAY_LEVELS, showAxisLabels: true }));
    expect(screen.queryByText(/^바꾼 것/)).toBeNull();
  });
});
