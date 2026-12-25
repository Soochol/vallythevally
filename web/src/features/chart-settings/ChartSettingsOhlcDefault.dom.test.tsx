// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsSections } from "./ChartSettingsDialog";

vi.mock("../../chart/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart/settings")>()),
  DEFAULT_SHOW_OHLC_CHANGE: true,
}));

const CELL = DEFAULT_LAYOUT.windows[0]!.id;
const showOhlcChange = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.showOhlcChange;
const reset = () => screen.getByRole<HTMLButtonElement>("button", { name: /기본값 복원/ });

beforeEach(installDomShims);
resetDomAfterEach();

test("등락률 표시의 수정 표시와 기본값 복원은 이름 붙인 기본값을 따른다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setShowOhlcChange(CELL, true);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
  expect(reset().disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: /봉 값 옆 등락률/ }));
  expect(showOhlcChange()).toBe(false);
  expect(reset().disabled).toBe(false);
  fireEvent.click(reset());
  expect(showOhlcChange()).toBe(true);
});
