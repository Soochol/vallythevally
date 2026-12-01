import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { windowId } from "../layout/kinds";
import {
  HOVER_TRANSIT_MS,
  hoverChartActivate,
  hoverChartLeave,
  hoverChartMove,
  hoverTopbarBoundary,
  resetChartHover,
} from "./chartHover";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { periodTargetCellId, useSelectionStore } from "./selection";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");

function loadTwoCharts() {
  const [first, ...others] = DEFAULT_LAYOUT.windows;
  const second = { ...chartWindows(DEFAULT_LAYOUT)[0]!, id: CELL_2, period: "15m" as const };
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [first!, second, ...others],
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  loadTwoCharts();
  useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: null });
  resetChartHover();
});

afterEach(() => {
  resetChartHover();
  vi.useRealTimers();
});

const target = () => periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState());

test("활성 차트를 클릭한 뒤 상단 바로 올라가며 위 차트를 지나쳐도 호버 대상이 바뀌지 않는다", () => {
  hoverChartActivate(650);
  useSelectionStore.getState().setActiveCell(CELL_2);
  expect(target()).toBe(CELL_2);

  for (const y of [460, 400, 340, 280, 220, 160, 100]) {
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(60);
    expect(target()).toBe(CELL_2);
  }

  hoverChartLeave(CELL_1);
  hoverTopbarBoundary(24);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS * 2);
  expect(target()).toBe(CELL_2);

  hoverChartMove(CELL_1, 180);
  expect(target()).toBe(CELL_1);
});

test("아래 차트에 호버한 상태에서 상단 바로 올라가며 위 차트를 지나쳐도 마지막 호버 차트가 유지된다", () => {
  hoverChartMove(CELL_2, 650);
  expect(target()).toBe(CELL_2);

  for (const y of [450, 350, 250, 150, 90]) {
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(50);
    expect(target()).toBe(CELL_2);
  }

  hoverChartLeave(CELL_1);
  hoverTopbarBoundary(24);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS * 2);
  expect(target()).toBe(CELL_2);
});

test("활성 차트를 클릭한 뒤 다른 차트에 머물거나 가로로 움직이면 대기 후 그 차트로 호버가 전환된다", () => {
  hoverChartActivate(650);
  useSelectionStore.getState().setActiveCell(CELL_2);

  hoverChartMove(CELL_1, 250);
  expect(target()).toBe(CELL_2);

  vi.advanceTimersByTime(HOVER_TRANSIT_MS / 2);
  hoverChartMove(CELL_1, 250);
  expect(target()).toBe(CELL_2);

  vi.advanceTimersByTime(HOVER_TRANSIT_MS / 2);
  expect(target()).toBe(CELL_1);
});

test("활성 차트를 클릭한 뒤 다른 차트에 잠깐 들어갔다 빠져나오면 대기 호버가 취소된다", () => {
  hoverChartActivate(650);
  useSelectionStore.getState().setActiveCell(CELL_2);

  hoverChartMove(CELL_1, 250);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS - 20);
  hoverChartLeave(CELL_1);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS);
  expect(target()).toBe(CELL_2);
});

test("1px씩 부드럽거나 대각선으로 올라가며 200ms 이상 다른 차트를 지나쳐도 호버 대상을 빼앗기지 않는다", () => {
  hoverChartMove(CELL_2, 300);
  expect(target()).toBe(CELL_2);

  hoverChartMove(CELL_2, 299);
  vi.advanceTimersByTime(20);
  hoverChartMove(CELL_1, 299);
  expect(target()).toBe(CELL_2);

  for (let i = 1; i <= 15; i += 1) {
    vi.advanceTimersByTime(25);
    hoverChartMove(CELL_1, 299 - i);
    expect(target()).toBe(CELL_2);
  }

  hoverChartLeave(CELL_1);
  hoverTopbarBoundary(24);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS * 2);
  expect(target()).toBe(CELL_2);
});
