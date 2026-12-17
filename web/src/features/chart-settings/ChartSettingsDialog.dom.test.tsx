// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, type PeriodSettingsMap, SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { DEFAULT_LAYOUT, chartWindow, useLayoutStore } from "../../stores/layout";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsSections } from "./ChartSettingsDialog";

const CELL = DEFAULT_LAYOUT.windows[0]!.id;
const chartSettings = () => chartWindow(useLayoutStore.getState().layout, CELL).chartSettings;
const reset = () => screen.getByRole<HTMLButtonElement>("button", { name: /기본값 복원/ });

function renderSettings(templates: PeriodSettingsMap) {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: templates }, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setChartSettings(CELL, { ...SAVED_CHART_BASE_SETTINGS, style: "area", compare: ["000660"] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
}

beforeEach(installDomShims);
resetDomAfterEach();

test("기본값 복원은 코드 기본값으로 돌리고 지표와 비교 종목은 그대로 둔다", () => {
  renderSettings({});
  fireEvent.click(reset());
  const daily = defaultChartSettings("D");
  expect(chartSettings()).toEqual({ ...daily, indicators: SAVED_CHART_BASE_SETTINGS.indicators, panels: SAVED_CHART_BASE_SETTINGS.panels, compare: ["000660"] });
  expect(reset().disabled).toBe(true);
});

test("기본값 복원은 사용자 기본값이 있으면 그것으로 돌린다", () => {
  renderSettings({ D: { ...CODE_DEFAULT_PERIOD_SETTINGS.D, style: "line", showExtremes: false } });
  fireEvent.click(reset());
  expect(chartSettings()).toMatchObject({ style: "line", showExtremes: false, compare: ["000660"] });
  expect(reset().disabled).toBe(true);
});

test("차트 설정 팝오버는 공용 틀의 '차트 설정' 머리와 닫기 단추와 아래 줄 단추를 쓴다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: {} }, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  let closed = 0;
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} onClose={() => { closed += 1; }} />
    </QueryClientProvider>,
  );
  const frame = container.querySelector(".pop-frame")!;
  expect(frame.querySelector(".pop-frame-head .pop-frame-title")?.textContent).toBe("차트 설정");
  expect(frame.querySelector(".pop-frame-foot")?.contains(reset())).toBe(true);
  expect(frame.querySelector("h2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(closed).toBe(1);
});
