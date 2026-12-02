import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { windowId } from "../layout/kinds";
import {
  cancelChartHover,
  HOVER_TRANSIT_MS,
  hoverChartActivate,
  hoverChartLeave,
  hoverChartMove,
  hoverTopbarEnter,
  POST_CLICK_GUARD_MS,
  resetChartHover,
  trackGlobalPointer,
} from "./chartHover";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { periodTargetCellId, useSelectionStore } from "./selection";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");
const CELL_3 = windowId("cell-2");

function loadThreeCharts() {
  const [first, ...others] = DEFAULT_LAYOUT.windows;
  const second = { ...chartWindows(DEFAULT_LAYOUT)[0]!, id: CELL_2, period: "15m" as const };
  const third = { ...chartWindows(DEFAULT_LAYOUT)[0]!, id: CELL_3, period: "W" as const };
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [first!, second, third, ...others],
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  loadThreeCharts();
  useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: null });
  resetChartHover();
});

afterEach(() => {
  resetChartHover();
  vi.useRealTimers();
});

const target = () => periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState());

test("활성 차트를 클릭한 뒤 상단 바로 올라가며 위 차트를 지나쳐도 호버 대상이 바뀌지 않는다", () => {
  hoverChartActivate(CELL_2, 650);
  useSelectionStore.getState().setActiveCell(CELL_2);
  expect(target()).toBe(CELL_2);

  for (const y of [460, 400, 340, 280, 220, 160, 100]) {
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(60);
    expect(target()).toBe(CELL_2);
  }

  hoverChartLeave(CELL_1);
  hoverTopbarEnter(24);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS * 2);
  expect(target()).toBe(CELL_2);

  hoverChartMove(CELL_1, 180);
  expect(target()).toBe(CELL_1);
});

test("위 차트를 클릭한 뒤 아래 차트로 내려가면 가드가 즉시 풀려 0ms로 호버가 전환되고 위 차트에 묶이지 않는다", () => {
  hoverChartActivate(CELL_1, 200);
  useSelectionStore.getState().setActiveCell(CELL_1);

  hoverChartMove(CELL_2, 520);
  expect(target()).toBe(CELL_2);

  hoverChartMove(CELL_2, 480);
  expect(target()).toBe(CELL_2);
});

test("클릭 가드는 만료 시간이 지나면 풀리고 비포인터 activeCell 변경은 기존 가드까지 비운다", () => {
  hoverChartActivate(CELL_2, 450);
  useSelectionStore.getState().setActiveCell(CELL_2);

  vi.advanceTimersByTime(POST_CLICK_GUARD_MS + 10);
  hoverChartMove(CELL_1, 450);
  expect(target()).toBe(CELL_1);

  hoverChartActivate(CELL_2, 300);
  useSelectionStore.getState().setActiveCell(CELL_2);
  useSelectionStore.getState().setActiveCell(CELL_3);
  hoverChartMove(CELL_2, 300);
  expect(target()).toBe(CELL_2);
});

test("도킹 헤더·비차트 창·분봉 팝오버 경유 뒤 위로 이동해도 전역 lastY 추적으로 통과 차트 탈취를 막는다", () => {
  useSelectionStore.getState().setActiveCell(CELL_2);
  hoverChartMove(CELL_1, 200);
  expect(target()).toBe(CELL_1);

  trackGlobalPointer(460);
  useSelectionStore.getState().clearHoveredCell();
  cancelChartHover();
  expect(target()).toBe(CELL_2);

  for (const y of [420, 340, 240, 120]) {
    trackGlobalPointer(y);
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(50);
    expect(target()).toBe(CELL_2);
  }
  hoverChartLeave(CELL_1);
  hoverTopbarEnter(24);
  expect(target()).toBe(CELL_2);

  trackGlobalPointer(180);
  for (const y of [160, 120, 80]) {
    trackGlobalPointer(y);
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(50);
    expect(target()).toBe(CELL_2);
  }
  hoverChartLeave(CELL_1);
  hoverTopbarEnter(24);
  expect(target()).toBe(CELL_2);
});

test("호버 전용 상향·대각선 통과 중 1~4px 하향 흔들림 뒤 상향 회복이 일어나면 대기 타이머가 연장된다", () => {
  hoverChartMove(CELL_2, 300);
  expect(target()).toBe(CELL_2);

  for (const y of [295, 290]) {
    trackGlobalPointer(y);
    hoverChartMove(CELL_1, y);
    vi.advanceTimersByTime(20);
  }
  expect(target()).toBe(CELL_2);

  vi.advanceTimersByTime(HOVER_TRANSIT_MS - 120);
  trackGlobalPointer(294);
  hoverChartMove(CELL_1, 294);
  expect(target()).toBe(CELL_2);

  vi.advanceTimersByTime(80);
  trackGlobalPointer(291);
  vi.advanceTimersByTime(5);
  hoverChartMove(CELL_1, 291);

  vi.advanceTimersByTime(120);
  expect(target()).toBe(CELL_2);

  hoverChartLeave(CELL_1);
  hoverTopbarEnter(24);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS * 2);
  expect(target()).toBe(CELL_2);
});

test("상향 이동 직후 키보드 등으로 activeCell이 바뀌면 이전 상향 상태가 비워져 다음 가로 호버가 즉시 전환된다", () => {
  trackGlobalPointer(300);
  trackGlobalPointer(295);
  useSelectionStore.getState().setActiveCell(CELL_3);

  hoverChartMove(CELL_2, 295);
  expect(target()).toBe(CELL_2);
});

test("활성 차트를 클릭한 뒤 다른 차트에 머물거나 가로로 움직이면 대기 후 그 차트로 호버가 전환된다", () => {
  hoverChartActivate(CELL_2, 650);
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
  hoverChartActivate(CELL_2, 650);
  useSelectionStore.getState().setActiveCell(CELL_2);

  hoverChartMove(CELL_1, 250);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS - 20);
  hoverChartLeave(CELL_1);
  vi.advanceTimersByTime(HOVER_TRANSIT_MS);
  expect(target()).toBe(CELL_2);
});
