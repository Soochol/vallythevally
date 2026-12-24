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
  const color = screen.getByRole<HTMLButtonElement>("button", { name: "현재가 선 색" });
  const reset = screen.getByRole<HTMLButtonElement>("button", { name: "기본값 복원" });
  expect(color.textContent).toBe("무채색 5");
  expect(reset.disabled).toBe(true);

  fireEvent.click(color);
  const dialog = screen.getByRole("dialog", { name: "현재가 선 색" });
  fireEvent.click(within(dialog).getByRole("button", { name: /^노랑/ }));
  expect(priceLine().color).toBe("pal-yellow-base");

  fireEvent.click(screen.getByRole("combobox", { name: "현재가 선 굵기" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "2px" }));
  fireEvent.click(screen.getByRole("combobox", { name: "현재가 선 모양" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "파선" }));
  fireEvent.click(screen.getByRole("switch", { name: "현재가 선" }));
  expect(priceLine()).toEqual({ on: false, color: "pal-yellow-base", width: 2, dash: "dashed" });
  expect(color.disabled).toBe(true);

  fireEvent.click(reset);
  expect(priceLine()).toEqual(DEFAULT_PRICE_LINE);
});
