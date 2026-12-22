// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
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

function renderTimeSection(options: { period?: Period; settings?: Partial<ChartSettings>; templates?: PeriodSettingsMap } = {}) {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: options.templates ?? {} }, {});
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const period = options.period ?? "D";
  useLayoutStore.getState().setPeriod(CELL, period);
  useLayoutStore.getState().setChartSettings(CELL, { ...defaultChartSettings(period, options.templates ?? {}), ...options.settings });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <ChartSettingsSections cellId={CELL} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "시간" }));
}

test("시간 탭은 오른쪽 여백 입력과 0·3·6·12·24 프리셋을 보이고 기본 6이 눌려 있다", () => {
  renderTimeSection();
  const input = screen.getByRole<HTMLInputElement>("spinbutton", { name: "오른쪽 여백 직접 입력" });
  expect(input.value).toBe("6");
  const group = screen.getByRole("group", { name: "오른쪽 여백" });
  expect(within(group).getAllByRole("button").map((btn) => btn.textContent)).toEqual(["0", "3", "6", "12", "24"]);
  expect(within(group).getByRole("button", { name: "6" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("마지막 봉 오른쪽에 비워 두는 폭")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "시간" }).getAttribute("data-modified")).toBeNull();
});

test("오른쪽 여백 직접 입력은 0~100으로 자르고 빈 값은 6으로 돌리며 시간 탭 변경 표시와 기본값 복원에 반영한다", () => {
  renderTimeSection();
  const input = screen.getByRole<HTMLInputElement>("spinbutton", { name: "오른쪽 여백 직접 입력" });
  const timeTab = screen.getByRole("tab", { name: "시간" });

  fireEvent.change(input, { target: { value: "150" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chartSettings().rightOffset).toBe(100);
  expect(input.value).toBe("100");
  expect(timeTab.getAttribute("data-modified")).toBe("true");

  fireEvent.change(input, { target: { value: "-1" } });
  fireEvent.blur(input);
  expect(chartSettings().rightOffset).toBe(0);
  expect(input.value).toBe("0");
  expect(within(screen.getByRole("group", { name: "오른쪽 여백" })).getByRole("button", { name: "0" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.change(input, { target: { value: "" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chartSettings().rightOffset).toBe(6);
  expect(input.value).toBe("6");
  expect(timeTab.getAttribute("data-modified")).toBeNull();

  fireEvent.click(within(screen.getByRole("group", { name: "오른쪽 여백" })).getByRole("button", { name: "24" }));
  expect(chartSettings().rightOffset).toBe(24);
  expect(timeTab.getAttribute("data-modified")).toBe("true");

  fireEvent.click(reset());
  expect(chartSettings().rightOffset).toBe(6);
  expect(input.value).toBe("6");
  expect(timeTab.getAttribute("data-modified")).toBeNull();
  expect(reset().disabled).toBe(true);
});

test("일목균형표가 켜져 있고 설정 여백이 구름 바닥보다 작으면 늘어남 안내를 보이고 충분히 크면 일반 안내로 돌아온다", () => {
  const withIchimoku: Partial<ChartSettings> = {
    rightOffset: 6,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      {
        id: "ichi-1",
        spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
        panel: "price",
        visible: true,
        style: { colors: ["ind-1", "ind-2", "up", "down", "ind-5"], width: 1 },
      },
    ],
  };
  renderTimeSection({ settings: withIchimoku });
  expect(screen.getByText("일목균형표 구름이 보이게 30봉으로 늘림")).toBeTruthy();

  const input = screen.getByRole<HTMLInputElement>("spinbutton", { name: "오른쪽 여백 직접 입력" });
  fireEvent.change(input, { target: { value: "40" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chartSettings().rightOffset).toBe(40);
  expect(screen.getByText("마지막 봉 오른쪽에 비워 두는 폭")).toBeTruthy();
  expect(screen.queryByText(/일목균형표 구름이 보이게/)).toBeNull();
});

test("분기·연봉 자동에서는 전체 기간 안내를 보이고 보이는 봉 수를 고정하면 일반 안내로 바뀐다", () => {
  renderTimeSection({ period: "Q", settings: { visibleBars: null, rightOffset: 24 } });
  expect(screen.getByText("전체 기간을 보는 중에는 최대 2.5봉")).toBeTruthy();

  fireEvent.click(within(screen.getByRole("group", { name: "화면에 보이는 봉" })).getByRole("button", { name: "60" }));
  expect(chartSettings().visibleBars).toBe(60);
  expect(screen.getByText("마지막 봉 오른쪽에 비워 두는 폭")).toBeTruthy();
});
