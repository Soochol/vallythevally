import { expect, test } from "vitest";
import { COMPACT_WIDTH, flowBandHeight, flowCollapsesTable, flowGeometry, VALUE_AXIS_WIDTH } from "./geometry";

test("폭 300px 아래에서는 오른쪽 값 축을 접는다", () => {
  const wide = flowGeometry(COMPACT_WIDTH, 120);
  const narrow = flowGeometry(COMPACT_WIDTH - 1, 120);
  expect(wide.compact).toBe(false);
  expect(wide.plot.w).toBe(COMPACT_WIDTH - VALUE_AXIS_WIDTH);
  expect(narrow.compact).toBe(true);
  expect(narrow.plot.w).toBe(COMPACT_WIDTH - 1);
});

test("선 구역과 막대 구역과 시간 축이 겹치지 않고 높이를 다 쓴다", () => {
  for (const height of [96, 120, 180]) {
    const { plot, bars, timeAxisY } = flowGeometry(400, height);
    expect(plot.y + plot.h).toBeLessThanOrEqual(bars.y);
    expect(bars.y + bars.h).toBeLessThanOrEqual(timeAxisY);
    expect(plot.h).toBeGreaterThan(0);
    expect(bars.h).toBeGreaterThanOrEqual(20);
  }
});

test("그래프 띠 높이는 창 높이의 34%이고 96~180px 사이다", () => {
  expect(flowBandHeight(300)).toBe(102);
  expect(flowBandHeight(200)).toBe(96);
  expect(flowBandHeight(900)).toBe(180);
});

test("창 높이가 280px보다 낮으면 표를 접는다", () => {
  expect(flowCollapsesTable(279)).toBe(true);
  expect(flowCollapsesTable(280)).toBe(false);
});
