// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_PRICE_LINE } from "../../chart/priceLine";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsSections } from "./ChartSettingsDialog";

const CELL = DEFAULT_LAYOUT.windows[0]!.id;
const priceLine = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.priceLine;

beforeEach(installDomShims);
resetDomAfterEach();

test.each(["1m", "D"] as const)("%s 차트에서 현재가 선의 색·굵기·모양을 바꾸고, 기본값으로 되돌린다", (period) => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setPeriod(CELL, period);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
  const reset = screen.getByRole<HTMLButtonElement>("button", { name: "처음 값으로" });
  expect(reset.disabled).toBe(true);

  fireEvent.click(screen.getByRole("switch", { name: "현재가 선" }));
  fireEvent.click(screen.getByRole("button", { name: "현재가 선 색·굵기·모양" }));
  const dialog = within(screen.getByRole("dialog", { name: "현재가 선 색·굵기·모양" }));
  fireEvent.click(dialog.getByRole("button", { name: /^노랑/ }));
  fireEvent.click(dialog.getByRole("button", { name: "2px" }));
  fireEvent.click(dialog.getByRole("button", { name: "파선" }));
  fireEvent.click(screen.getByRole("switch", { name: "현재가 선" }));
  expect(priceLine()).toEqual({ on: false, color: "pal-yellow-base", width: 2, dash: "dashed" });
  expect(screen.queryByRole("button", { name: "현재가 선 색·굵기·모양" })).toBeNull();

  fireEvent.click(reset);
  expect(priceLine()).toEqual({ ...DEFAULT_PRICE_LINE, on: false });
});

test("내 평단 선·내 매매·봉 남은 시간은 꺼진 채로 열리고 켠 뒤 처음 값으로 되돌린다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
  const shown = () => {
    const { averageLine, showOwnTrades, showBarCountdown } = chartWindow(useLayoutStore.getState().layout, CELL).chartSettings;
    return [averageLine.on, showOwnTrades, showBarCountdown];
  };
  expect(shown()).toEqual([false, false, false]);

  for (const name of ["내 평단 선", "내 매매", "봉 남은 시간"]) fireEvent.click(screen.getByRole("switch", { name }));
  expect(shown()).toEqual([true, true, true]);

  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  expect(shown()).toEqual([false, false, false]);
});
