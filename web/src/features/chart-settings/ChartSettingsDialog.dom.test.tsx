// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Period } from "../../api/generated/Period";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, type ChartSettings, type PeriodSettingsMap, SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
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

function renderPeriod(options: { period?: Period; settings?: Partial<ChartSettings> } = {}) {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: {} }, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const period = options.period ?? "D";
  useLayoutStore.getState().setPeriod(CELL, period);
  useLayoutStore.getState().setChartSettings(CELL, { ...defaultChartSettings(period, {}), ...options.settings });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
}

const picker = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label} `) });
const commitCount = (label: string, inputLabel: string, value: string) => {
  fireEvent.click(picker(label));
  const input = screen.getByRole("spinbutton", { name: inputLabel });
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
};

test("탭 없이 모든 묶음을 한 화면에 보인다", () => {
  renderPeriod({ period: "1m" });
  expect(screen.queryByRole("tab")).toBeNull();
  for (const name of ["봉 모양", "선", "최고·최저 등락률", "가격 축", "표시", "시간", "모든 차트에 함께 적용"]) expect(screen.getAllByRole("group", { name }).length).toBeGreaterThan(0);
});

test("오른쪽 여백은 목록과 직접 입력으로 바꾸고 0~100으로 자르며 빈 값은 6으로 돌린다", () => {
  renderPeriod();
  expect(picker("오른쪽 여백").textContent).toBe("6봉");
  commitCount("오른쪽 여백", "오른쪽 여백 직접 입력", "150");
  expect(chartSettings().rightOffset).toBe(100);
  expect(picker("오른쪽 여백").textContent).toBe("100봉");
  expect(screen.getByText("바꾼 것 1")).toBeTruthy();
  commitCount("오른쪽 여백", "오른쪽 여백 직접 입력", "-1");
  expect(chartSettings().rightOffset).toBe(0);
  commitCount("오른쪽 여백", "오른쪽 여백 직접 입력", "");
  expect(chartSettings().rightOffset).toBe(6);
  fireEvent.click(picker("오른쪽 여백"));
  fireEvent.click(screen.getByRole("radio", { name: "24봉" }));
  expect(chartSettings().rightOffset).toBe(24);
  expect(screen.queryByRole("radiogroup", { name: "오른쪽 여백" })).toBeNull();
  fireEvent.click(reset());
  expect(chartSettings().rightOffset).toBe(6);
  expect(reset().disabled).toBe(true);
  expect(screen.queryByText(/^바꾼 것/)).toBeNull();
});

test("일목균형표 구름 때문에 여백이 늘어나면 안내를 보이고 충분히 크면 숨긴다", () => {
  renderPeriod({ settings: {
    rightOffset: 6,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      { id: "ichi-1", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1", "ind-2", "up", "down", "ind-5"], width: 1 } },
    ],
  } });
  expect(screen.getByText("일목균형표 구름이 보이게 30봉으로 늘림")).toBeTruthy();
  commitCount("오른쪽 여백", "오른쪽 여백 직접 입력", "40");
  expect(screen.queryByText(/일목균형표 구름이 보이게/)).toBeNull();
});

test("분기봉 자동에서는 전체 기간 안내를 보이고 봉 수를 고정하면 숨긴다", () => {
  renderPeriod({ period: "Q", settings: { visibleBars: null, rightOffset: 24 } });
  expect(screen.getByText("전체 기간을 보는 중에는 최대 2.5봉")).toBeTruthy();
  fireEvent.click(picker("보이는 봉"));
  fireEvent.click(screen.getByRole("radio", { name: "60봉" }));
  expect(chartSettings().visibleBars).toBe(60);
  expect(screen.queryByText("전체 기간을 보는 중에는 최대 2.5봉")).toBeNull();
});

test("최고·최저는 끔과 두 기준을 한 번에 고르고 끄더라도 기준을 기억한다", () => {
  renderPeriod({ settings: { showExtremes: true, extremeBasis: "extreme" } });
  fireEvent.click(screen.getByRole("button", { name: "끔" }));
  expect(chartSettings()).toMatchObject({ showExtremes: false, extremeBasis: "extreme" });
  fireEvent.click(screen.getByRole("button", { name: "현재가 대비" }));
  expect(chartSettings()).toMatchObject({ showExtremes: true, extremeBasis: "last" });
});

test("십자선 연동은 끔과 범위를 한 목록에서 고르고 차트 기본값 복원의 영향을 받지 않는다", () => {
  renderPeriod();
  const choose = (name: string) => {
    fireEvent.click(screen.getByRole("combobox", { name: "십자선 연동" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  choose("같은 종목");
  expect(useUiStore.getState().prefs.crosshairSync).toEqual({ enabled: true, scope: "symbol" });
  choose("끔");
  expect(useUiStore.getState().prefs.crosshairSync).toEqual({ enabled: false, scope: "symbol" });
  expect(reset().disabled).toBe(true);
});
