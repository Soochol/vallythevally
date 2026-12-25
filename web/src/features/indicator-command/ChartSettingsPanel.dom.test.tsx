// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartSettingsButton } from "../workspace/ChartSettingsButton";
import { ChartPopHost } from "./ChartPopHost";
import { ChartSettingsPanel } from "./ChartSettingsPanel";
import { loadIndicatorAdd } from "./IndicatorAdd";
import { loadIndicatorDetail } from "./IndicatorDetail";
import { toggleChartSettings } from "./open";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

await Promise.all([loadIndicatorAdd(), loadIndicatorDetail()]);

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  });
}

beforeEach(() => {
  installDomShims();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useSelectionStore.setState({
    activeCell: firstCellId(),
    hoveredCell: null,
    dialog: null,
    chartPop: null,
    chartSettingsPanelTab: "indicators",
    chartSettingsPanels: {},
  });
});

resetDomAfterEach();

function renderHarness(cellId = firstCellId()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <header className="desktop-topbar" data-testid="topbar">
        <button
          type="button"
          data-chart-pop-opener="settings"
          aria-label="차트 설정"
          onClick={(event) => toggleChartSettings(cellId, event.currentTarget)}
        >
          차트
        </button>
      </header>
      <ChartSettingsButton cellId={cellId} />
      <section data-cell={cellId} onPointerDown={(event) => event.stopPropagation()}>
        <canvas data-testid="chart-canvas" onPointerDown={(event) => event.stopPropagation()} />
        <button type="button" data-indicator-edit="ma" data-testid="legend-edit">
          이동평균
        </button>
      </section>
      <section data-canvas-window="watchlist" data-testid="other-window" onPointerDown={(event) => event.stopPropagation()}>
        관심종목
      </section>
      <ChartSettingsPanel cellId={cellId} />
      <ChartPopHost />
    </QueryClientProvider>,
  );
}

test("차트 설정 패널은 차트 캔버스나 다른 창을 클릭하면 stopPropagation과 무관하게 닫힌다", () => {
  const cellId = firstCellId();
  renderHarness(cellId);

  const toggle = screen.getByRole("button", { name: "차트 설정 패널" });
  fireEvent.click(toggle);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBeTruthy();

  pointerDown(screen.getByTestId("chart-canvas"));
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();
  expect(useSelectionStore.getState().chartSettingsPanels[cellId]).toBeUndefined();

  fireEvent.click(toggle);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBeTruthy();

  pointerDown(screen.getByTestId("other-window"));
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();
  expect(useSelectionStore.getState().chartSettingsPanels[cellId]).toBeUndefined();
});

test("차트 설정 패널 내부 조작과 포털 색상 창·상단 막대에서는 열린 채고, 범례의 숫자·이름을 누르거나 토글·Esc로 닫힌다", async () => {
  const cellId = firstCellId();
  useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel");
  renderHarness(cellId);

  const toggle = screen.getByRole("button", { name: "차트 설정 패널" });
  fireEvent.click(toggle);
  const panel = screen.getByRole("dialog", { name: "차트 설정 패널" });

  const settingsTab = screen.getByRole("tab", { name: "차트 설정" });
  pointerDown(settingsTab);
  fireEvent.click(settingsTab);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);

  const horzSwitch = await screen.findByRole("switch", { name: "가로 격자선" });
  pointerDown(horzSwitch);
  fireEvent.click(horzSwitch);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);

  fireEvent.click(screen.getByRole("button", { name: /^보이는 봉 / }));
  const barsInput = screen.getByLabelText("보이는 봉 수 직접 입력");
  pointerDown(barsInput);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);

  const indicatorsTab = screen.getByRole("tab", { name: /^지표/ });
  pointerDown(indicatorsTab);
  fireEvent.click(indicatorsTab);
  fireEvent.click(await screen.findByRole("option", { name: "RSI" }));
  fireEvent.click(await screen.findByRole("button", { name: "색 더 보기" }));
  fireEvent.click(screen.getByRole("button", { name: "직접 고르기" }));
  const colorDialog = screen.getByRole("dialog", { name: "선 색" });
  pointerDown(colorDialog);
  expect(screen.getByRole("dialog", { name: "선 색" })).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);

  pointerDown(screen.getByTestId("chart-canvas"));
  expect(screen.queryByRole("dialog", { name: "선 색" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);

  pointerDown(screen.getByTestId("topbar"));
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" })).toBe(panel);
  pointerDown(screen.getByTestId("legend-edit"));
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();

  fireEvent.click(toggle);
  pointerDown(toggle);
  fireEvent.click(toggle);
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();

  fireEvent.click(toggle);
  const reopenedTab = screen.getByRole("tab", { name: "차트 설정" });
  reopenedTab.focus();
  fireEvent.keyDown(reopenedTab, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

test("상단 막대 차트 설정 팝오버도 내부 클릭은 유지되고 차트 캔버스나 다른 창 클릭 시 닫힌다", async () => {
  renderHarness();

  const topbarButton = screen.getByRole("button", { name: "차트 설정" });
  fireEvent.click(topbarButton);
  const dialog = await screen.findByRole("dialog", { name: "차트 설정" });
  expect(dialog).toBeTruthy();

  expect(screen.getByRole("dialog", { name: "차트 설정" })).toBe(dialog);

  pointerDown(screen.getByTestId("chart-canvas"));
  expect(screen.queryByRole("dialog", { name: "차트 설정" })).toBeNull();

  fireEvent.click(topbarButton);
  expect(screen.getByRole("dialog", { name: "차트 설정" })).toBeTruthy();
  pointerDown(screen.getByTestId("other-window"));
  expect(screen.queryByRole("dialog", { name: "차트 설정" })).toBeNull();

  fireEvent.click(topbarButton);
  expect(screen.getByRole("dialog", { name: "차트 설정" })).toBeTruthy();
  pointerDown(topbarButton);
  fireEvent.click(topbarButton);
  expect(screen.queryByRole("dialog", { name: "차트 설정" })).toBeNull();
});

test("차트 설정 패널은 차트 폭을 줄이지 않는 팝오버로 뜨고 다시 열면 마지막에 본 탭을 보인다", () => {
  renderHarness();
  const toggle = screen.getByRole("button", { name: "차트 설정 패널" });
  fireEvent.click(toggle);
  expect(screen.getByRole("dialog", { name: "차트 설정 패널" }).hasAttribute("popover")).toBe(true);
  expect(screen.getByRole("tab", { name: /^지표/ }).getAttribute("aria-selected")).toBe("true");

  fireEvent.click(screen.getByRole("tab", { name: "차트 설정" }));
  fireEvent.click(toggle);
  expect(screen.queryByRole("dialog", { name: "차트 설정 패널" })).toBeNull();

  fireEvent.click(toggle);
  expect(screen.getByRole("tab", { name: "차트 설정" }).getAttribute("aria-selected")).toBe("true");
});
