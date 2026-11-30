// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChartRightPanel } from "./ChartRightPanel";
import { IndicatorDetailPanel } from "./IndicatorDetailPanel";
import { openIndicatorBubble } from "./open";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;

beforeEach(() => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useSelectionStore.setState({
    activeCell: firstCellId(),
    dialog: null,
    chartPop: null,
    chartRightPanels: {},
  });
});

resetDomAfterEach();

function ConnectedDetail({ cellId }: { cellId: ReturnType<typeof firstCellId> }) {
  const detail = useSelectionStore((s) => s.chartRightPanels[cellId]?.detail ?? null);
  if (!detail) return null;
  return <IndicatorDetailPanel cellId={cellId} detail={detail} />;
}

test("보던 지표를 스토어에서 지우면 같은 종류의 다른 지표로 옮기고 없으면 detail이 null이 된다", async () => {
  const cellId = firstCellId();
  const rsi1 = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  const rsi2 = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 9, signal: null }, { colors: ["ind-2"], width: 1 }, "panel")!;

  useSelectionStore.getState().openChartRightPanelDetail(cellId, { kind: "rsi", indicatorId: rsi1, field: null });
  render(<ConnectedDetail cellId={cellId} />);

  expect(screen.getByRole("region", { name: "RSI 14 설정" })).toBeTruthy();

  act(() => {
    useLayoutStore.getState().removeIndicator(cellId, rsi1);
  });

  await waitFor(() => {
    expect(useSelectionStore.getState().chartRightPanels[cellId]?.detail).toEqual({
      kind: "rsi",
      indicatorId: rsi2,
      field: null,
    });
    expect(screen.getByRole("region", { name: "RSI 9 설정" })).toBeTruthy();
  });

  act(() => {
    useLayoutStore.getState().removeIndicator(cellId, rsi2);
  });

  await waitFor(() => {
    expect(useSelectionStore.getState().chartRightPanels[cellId]?.detail).toBeNull();
  });
});

test("detail에 field가 있으면 해당 입력칸에 초점이 간다", async () => {
  const cellId = firstCellId();
  const rsi = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  useSelectionStore.getState().openChartRightPanelDetail(cellId, { kind: "rsi", indicatorId: rsi, field: "period" });

  render(<ConnectedDetail cellId={cellId} />);

  const input = screen.getByLabelText("기간") as HTMLInputElement;
  await waitFor(() => {
    expect(document.activeElement).toBe(input);
  });
});

test("데스크톱에서 범례 클릭은 우측 패널을 바로 열고 다른 범례로 전환하며 Esc 한 번에 닫고 초점을 되돌린다", async () => {
  installDomShims();
  const cellId = firstCellId();
  const rsiId = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  const macdId = useLayoutStore.getState().addIndicator(cellId, { kind: "macd", fast: 12, slow: 26, signal: 9 }, { colors: ["ind-2"], width: 1 }, "panel")!;

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <button type="button" data-testid="legend-rsi">RSI</button>
      <button type="button" data-testid="legend-macd">MACD</button>
      <ChartRightPanel cellId={cellId} overlay={false} />
    </QueryClientProvider>,
  );

  const rsiBtn = screen.getByTestId("legend-rsi");
  const macdBtn = screen.getByTestId("legend-macd");

  act(() => {
    openIndicatorBubble(cellId, rsiId, rsiBtn, null);
  });
  expect(screen.getByRole("complementary", { name: "차트 설정 패널" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "RSI 14 설정" })).toBeTruthy();
  expect(useSelectionStore.getState().chartPop).toBeNull();

  act(() => {
    openIndicatorBubble(cellId, macdId, macdBtn, null);
  });
  expect(screen.getByRole("region", { name: "MACD 12 26 9 설정" })).toBeTruthy();

  fireEvent.keyDown(document, { key: "Escape" });
  expect(useSelectionStore.getState().chartRightPanels[cellId]).toBeUndefined();
  expect(document.activeElement).toBe(macdBtn);
});

test("모바일 폭에서는 범례 클릭이 우측 패널 대신 하단 시트용 chartPop을 연다", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.includes("width >="),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const cellId = firstCellId();
  const rsiId = useLayoutStore.getState().addIndicator(cellId, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-1"], width: 1 }, "panel")!;
  const anchor = document.createElement("button");

  openIndicatorBubble(cellId, rsiId, anchor, "period");
  expect(useSelectionStore.getState().chartRightPanels[cellId]).toBeUndefined();
  expect(useSelectionStore.getState().chartPop).toEqual({
    kind: "indicator",
    cellId,
    indicatorId: rsiId,
    field: "period",
    anchor,
  });
});
