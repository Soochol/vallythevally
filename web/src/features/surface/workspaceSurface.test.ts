import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { chartWindow, chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { registerPhoneChart, registerPhoneSurface } from "./surfacePort";
import { getWorkspaceSurface } from "./workspaceSurface";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");

beforeEach(() => {
  const [, ...others] = DEFAULT_LAYOUT.windows;
  const baseChart = chartWindows(DEFAULT_LAYOUT)[0]!;
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      { ...baseChart, id: CELL_1, symbol: "005930", period: "D" },
      { ...baseChart, id: CELL_2, symbol: "000660", period: "15m" },
      ...others,
    ],
  });
  useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: CELL_1 });
});

afterEach(() => {
  registerPhoneChart(null);
  registerPhoneSurface(null);
});

describe("workspaceSurface", () => {
  test("F22: desktop.activeChart(preferredCellId)의 setPeriod와 stepPeriod는 activeCell·hoveredCell이 아닌 preferredCellId를 변경한다", () => {
    const surface = getWorkspaceSurface();
    expect(surface.kind).toBe("desktop");

    const target = surface.activeChart(CELL_2);
    expect(target?.cellId).toBe(CELL_2);

    target?.setPeriod("W");
    expect(chartWindow(useLayoutStore.getState().layout, CELL_2).period).toBe("W");
    expect(chartWindow(useLayoutStore.getState().layout, CELL_1).period).toBe("D");

    target?.stepPeriod(1);
    expect(chartWindow(useLayoutStore.getState().layout, CELL_2).period).toBe("M");
    expect(chartWindow(useLayoutStore.getState().layout, CELL_1).period).toBe("D");

    useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: CELL_2 });
    const defaultTarget = surface.activeChart();
    defaultTarget?.setPeriod("5m");
    expect(chartWindow(useLayoutStore.getState().layout, CELL_2).period).toBe("5m");
    expect(chartWindow(useLayoutStore.getState().layout, CELL_1).period).toBe("D");
  });
});
