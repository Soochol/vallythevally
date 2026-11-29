// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndicatorAddPanel } from "./IndicatorAddPanel";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const rsiCount = () =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.filter((i) => i.spec.kind === "rsi").length;

beforeEach(() => {
  const layout = structuredClone(DEFAULT_LAYOUT);
  const cell = chartWindows(layout)[0]!;
  cell.chartSettings.indicators = [
    { id: "rsi-1", spec: { kind: "rsi", period: 14, signal: null }, panel: "p1", visible: true, style: { colors: ["ind-1"], width: 1 } },
  ];
  cell.chartSettings.panels = [{ id: "p1", stretch: 1 }];
  useLayoutStore.getState().load(layout);
});

resetDomAfterEach();

function renderPanel(onConfigure?: (kind: string) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IndicatorAddPanel cellId={firstCellId()} section="indicators" onSection={() => {}} onConfigure={onConfigure} />
    </QueryClientProvider>,
  );
}

test("onConfigure가 없으면 설정 단추가 없고 하나 더 단추가 보인다", () => {
  renderPanel();
  expect(screen.queryByRole("button", { name: "RSI 설정" })).toBeNull();
  expect(screen.getByRole("button", { name: "RSI 하나 더" })).toBeTruthy();
});

test("onConfigure가 있으면 설정 단추가 보이고 하나 더는 없으며 눌러도 지표가 꺼지지 않는다", () => {
  const onConfigure = vi.fn();
  renderPanel(onConfigure);

  expect(screen.queryByRole("button", { name: "RSI 하나 더" })).toBeNull();
  const config = screen.getByRole("button", { name: "RSI 설정" });
  fireEvent.click(config);

  expect(onConfigure).toHaveBeenCalledWith("rsi");
  expect(rsiCount()).toBe(1);
});
