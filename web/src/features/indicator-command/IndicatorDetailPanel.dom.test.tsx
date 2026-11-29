// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndicatorDetailPanel } from "./IndicatorDetailPanel";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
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
