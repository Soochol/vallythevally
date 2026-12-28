import type { Time } from "lightweight-charts";
import { expect, test } from "vitest";
import { BaselineOverlayView, splitBaselineSegment } from "./baselineOverlay";

const time = 1_762_646_400 as Time;
const logY = (v: number) => 100 - 50 * Math.log2(v);

test("splitBaselineSegment은 기준선 위·아래 구간을 단일 세그먼트로 유지한다", () => {
  const yBase = logY(1);
  expect(splitBaselineSegment(10, logY(1.5), 1.5, 20, logY(2.0), 2.0, 1, yBase)).toEqual([
    { side: "top", x0: 10, y0: logY(1.5), x1: 20, y1: logY(2.0) },
  ]);
  expect(splitBaselineSegment(10, logY(0.5), 0.5, 20, logY(0.8), 0.8, 1, yBase)).toEqual([
    { side: "bottom", x0: 10, y0: logY(0.5), x1: 20, y1: logY(0.8) },
  ]);
  expect(splitBaselineSegment(10, logY(1), 1, 20, logY(2), 2, 1, yBase)).toEqual([
    { side: "top", x0: 10, y0: yBase, x1: 20, y1: logY(2) },
  ]);
  expect(splitBaselineSegment(10, logY(1), 1, 20, logY(0.5), 0.5, 1, yBase)).toEqual([
    { side: "bottom", x0: 10, y0: yBase, x1: 20, y1: logY(0.5) },
  ]);
});

test("splitBaselineSegment은 로그 눈금에서 1배 교차점을 대칭 중점으로 나눈다", () => {
  const yBase = logY(1);
  expect(yBase - logY(2.0)).toBeCloseTo(logY(0.5) - yBase, 10);

  const upCross = splitBaselineSegment(10, logY(0.5), 0.5, 30, logY(2.0), 2.0, 1, yBase);
  expect(upCross).toEqual([
    { side: "bottom", x0: 10, y0: logY(0.5), x1: 20, y1: yBase },
    { side: "top", x0: 20, y0: yBase, x1: 30, y1: logY(2.0) },
  ]);

  const downCross = splitBaselineSegment(10, logY(2.0), 2.0, 30, logY(0.5), 0.5, 1, yBase);
  expect(downCross).toEqual([
    { side: "top", x0: 10, y0: logY(2.0), x1: 20, y1: yBase },
    { side: "bottom", x0: 20, y0: yBase, x1: 30, y1: logY(0.5) },
  ]);
});

test("priceValueBuilder는 기준값 1과 현재 값을 함께 돌려준다", () => {
  const view = new BaselineOverlayView();
  expect(view.priceValueBuilder({ time, value: 1.85, base: 1.85 })).toEqual([1, 1.85]);
  expect(view.priceValueBuilder({ time, base: 0.6 })).toEqual([1, 0.6]);
  expect(view.isWhitespace({ time, base: 1.2 })).toBe(false);
  expect(view.isWhitespace({ time })).toBe(true);
});

test("renderer는 break에서 선을 끊고 고립 점은 원으로, dim 구간은 dim 색으로 그린다", () => {
  const view = new BaselineOverlayView();
  const strokes: { color: string; x0: number; x1: number }[] = [];
  const fills: { gradient: { y0: number; y1: number; stops: [number, string][] }; points: [number, number][] }[] = [];
  const arcs: { color: string; x: number; y: number }[] = [];
  let curX = 0;
  let curY = 0;
  let lastX = 0;
  let lastY = 0;
  let isArc = false;
  let path: [number, number][] = [];
  const ctx = {
    lineWidth: 0,
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineJoin: "",
    lineCap: "",
    save() {},
    restore() {},
    createLinearGradient(_x0: number, y0: number, _x1: number, y1: number) {
      const stops: [number, string][] = [];
      return { y0, y1, stops, addColorStop: (at: number, color: string) => stops.push([at, color]) };
    },
    beginPath() {
      isArc = false;
      path = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      curX = x;
      curY = y;
      path.push([x, y]);
    },
    lineTo(x: number, y: number) {
      lastX = x;
      lastY = y;
      path.push([x, y]);
    },
    arc(x: number, y: number) {
      isArc = true;
      arcs.push({ color: this.fillStyle, x, y });
    },
    fill() {
      if (isArc) return;
      const { y0, y1, stops } = this.fillStyle as unknown as { y0: number; y1: number; stops: [number, string][] };
      fills.push({ gradient: { y0, y1, stops }, points: path });
    },
    stroke() {
      strokes.push({ color: this.strokeStyle, x0: curX, x1: lastX });
    },
  };
  const bars = [
    { x: 10, time, originalData: { time, value: 0.5, base: 0.5 }, barColor: "" },
    { x: 30, time, originalData: { time, value: 2.0, base: 2.0 }, barColor: "" },
    { x: 50, time, originalData: { time, value: 1.5, base: 1.5, break: true as const, dim: true as const }, barColor: "" },
  ];
  view.update(
    { bars, barSpacing: 20, visibleRange: { from: 0, to: 3 } } as never,
    {
      ...view.defaultOptions(),
      baseValue: 1,
      topColor: "#5B9BFF",
      bottomColor: "#FF6B78",
      dimTopColor: "#223344",
      dimBottomColor: "#442222",
      lineWidth: 2,
    },
  );
  view.renderer().draw(
    { useMediaCoordinateSpace: (run: (scope: { context: typeof ctx }) => void) => run({ context: ctx }) } as never,
    logY as never,
    false,
    undefined,
  );
  expect(curY).toBeTypeOf("number");
  expect(lastY).toBeTypeOf("number");
  expect(strokes).toEqual([
    { color: "#FF6B78", x0: 10, x1: 20 },
    { color: "#5B9BFF", x0: 20, x1: 30 },
  ]);
  expect(fills).toEqual([
    {
      gradient: { y0: 100, y1: 150, stops: [[0, "rgba(255, 107, 120, 0)"], [1, "rgba(255, 107, 120, 0.44)"]] },
      points: [[10, 100], [10, 150], [20, 100], [20, 100]],
    },
    {
      gradient: { y0: 100, y1: 50, stops: [[0, "rgba(91, 155, 255, 0)"], [1, "rgba(91, 155, 255, 0.44)"]] },
      points: [[20, 100], [20, 100], [30, 50], [30, 100]],
    },
  ]);
  expect(arcs).toEqual([{ color: "#223344", x: 50, y: logY(1.5) }]);
});

test("renderer는 visibleRange 밖(from-1, to)의 오래된 바를 읽지 않고 [from, to) 범위만 그린다", () => {
  const view = new BaselineOverlayView();
  const strokes: { color: string; x0: number; x1: number; lineWidth: number }[] = [];
  const accessedIndices: number[] = [];
  let curX = 0;
  let lastX = 0;
  const ctx = {
    lineWidth: 0,
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineJoin: "",
    lineCap: "",
    save() {},
    restore() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    beginPath() {},
    closePath() {},
    moveTo(x: number) {
      curX = x;
    },
    lineTo(x: number) {
      lastX = x;
    },
    arc() {},
    fill() {},
    stroke() {
      strokes.push({ color: this.strokeStyle, x0: curX, x1: lastX, lineWidth: this.lineWidth });
    },
  };
  const rawBars = [
    { x: -999, time, originalData: { time, value: 0.25, base: 0.25 }, barColor: "" },
    { x: 10, time, originalData: { time, value: 1.5, base: 1.5 }, barColor: "" },
    { x: 30, time, originalData: { time, value: 2.0, base: 2.0 }, barColor: "" },
    { x: 999, time, originalData: { time, value: 0.25, base: 0.25 }, barColor: "" },
  ];
  const bars = new Proxy(rawBars, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        accessedIndices.push(Number(prop));
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  view.update(
    { bars, barSpacing: 20, visibleRange: { from: 1, to: 3 } } as never,
    {
      ...view.defaultOptions(),
      baseValue: 1,
      topColor: "#5B9BFF",
      bottomColor: "#FF6B78",
      lineWidth: 3,
    },
  );
  view.renderer().draw(
    { useMediaCoordinateSpace: (run: (scope: { context: typeof ctx }) => void) => run({ context: ctx }) } as never,
    logY as never,
    false,
    undefined,
  );
  expect(accessedIndices).toEqual([1, 2]);
  expect(strokes).toEqual([{ color: "#5B9BFF", x0: 10, x1: 30, lineWidth: 3 }]);
});

test("점선은 기준선에서 색이 바뀌어도 무늬를 이어 그리고, 끊긴 뒤에는 처음부터 다시 그린다", () => {
  const view = new BaselineOverlayView();
  const dashes: { pattern: number[]; offset: number }[] = [];
  let pattern: number[] = [];
  const ctx = {
    lineDashOffset: 0,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    setLineDash(next: number[]) {
      pattern = next;
    },
    stroke() {
      dashes.push({ pattern, offset: this.lineDashOffset });
    },
  };
  const bar = (x: number, value: number, extra = {}) => ({ x, time, originalData: { time, value, base: value, ...extra }, barColor: "" });
  view.update(
    { bars: [bar(0, -30), bar(80, 30), bar(100, 30, { break: true }), bar(120, 30)], barSpacing: 20, visibleRange: { from: 0, to: 4 } } as never,
    { ...view.defaultOptions(), baseValue: 0, filled: false, lineWidth: 2, lineStyle: "dotted" },
  );
  view.renderer().draw({ useMediaCoordinateSpace: (run: (scope: { context: typeof ctx }) => void) => run({ context: ctx }) } as never, ((value: number) => -value) as never, false, undefined);
  expect(dashes.map(({ offset }) => offset)).toEqual([0, 50, 0]);
  expect(dashes.every((one) => one.pattern.length === 2)).toBe(true);
});
