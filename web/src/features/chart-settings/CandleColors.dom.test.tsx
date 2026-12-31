// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsSections } from "./ChartSettingsDialog";

const CELL = DEFAULT_LAYOUT.windows[0]!.id;
const candleColors = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings.candleColors;

beforeEach(installDomShims);
resetDomAfterEach();

test("차트 설정에서 양봉 색을 고르고 처음 값으로 되돌린다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^양봉 색/ }));
  fireEvent.click(screen.getByRole("button", { name: "청록 #00A993" }));
  expect(candleColors()).toEqual({ up: "pal-teal-base" });
  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  expect(candleColors()).toBeUndefined();
});
