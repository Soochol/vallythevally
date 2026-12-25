import { describe, expect, test } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId, type WindowId } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";
import { landedCanvas, moveLanding, resizeOnCanvas, type MoveDrag } from "./canvasDrag";

const AREA = workArea(1000, 600)!;
const LEFT = windowId("left");
const TOP = windowId("top");
const BOTTOM = windowId("bottom");
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const min = { w: 200, h: 150 };

const SHARED = new Map<WindowId, Rect>([[LEFT, rect(0, 0, 496, 600)], [TOP, rect(504, 0, 496, 296)], [BOTTOM, rect(504, 304, 496, 296)]]);
const resize = (dx: number, alone: boolean) => resizeOnCanvas({ rects: SHARED, grabbed: LEFT, handle: "e", offset: { x: dx, y: 0 }, minSizeOf: (id) => (id === BOTTOM ? { w: 300, h: 150 } : min), area: AREA }, alone);

describe("캔버스에서 경계를 끌 때", () => {
  test("Alt 없이 끌면 경계에 걸린 창이 모두 바뀐다", () => {
    expect(Object.fromEntries(resize(80, false).rects)).toEqual({ left: rect(0, 0, 576, 600), top: rect(584, 0, 416, 296), bottom: rect(584, 304, 416, 296) });
  });

  test("Alt를 누르면 잡은 창 하나만 바뀐다", () => {
    expect([...resize(-80, true).rects]).toEqual([[LEFT, rect(0, 0, 416, 600)]]);
  });

  test("옆 창이 최소 크기에서 멈추면 그 옆 창을 한계로 알려 준다", () => {
    const result = resize(400, false);
    expect(result.rects.get(BOTTOM)!.w).toBe(300);
    expect(result.limitedBy).toBe(BOTTOM);
  });
});

const WINDOW = (id: WindowId, at: Rect) => ({ id, rect: at, headHeight: 32 });
const drag = (over: Partial<MoveDrag>): MoveDrag => ({
  pointer: { x: 800, y: 450 },
  travelled: 200,
  alt: false,
  backToFront: [WINDOW(LEFT, rect(0, 0, 496, 600)), WINDOW(TOP, rect(504, 0, 496, 296))],
  min,
  area: AREA,
  ...over,
});

describe("캔버스에서 창을 옮길 때", () => {
  test("다른 창의 머리 위에서는 자리를 바꾼다", () => {
    expect(moveLanding(drag({ pointer: { x: 700, y: 20 } }))).toEqual({ kind: "swap", target: TOP });
  });

  test("머리가 겹친 자리에서는 맨 앞 창과 자리를 바꾼다", () => {
    const backToFront = [WINDOW(LEFT, rect(0, 0, 500, 300)), WINDOW(TOP, rect(100, 0, 500, 300))];
    expect(moveLanding(drag({ pointer: { x: 300, y: 20 }, backToFront }))).toEqual({ kind: "swap", target: TOP });
  });

  test("다른 창의 본문 위에서는 자유롭게 놓는다", () => {
    expect(moveLanding(drag({ pointer: { x: 700, y: 120 } }))).toEqual({ kind: "free" });
  });

  test("빈 곳에서는 그 빈 곳에 맞춘다", () => {
    expect(moveLanding(drag({}))).toEqual({ kind: "fill", rect: rect(504, 304, 496, 296) });
  });

  test.each([
    ["Alt를 눌렀을 때", { alt: true }],
    ["40px 넘게 옮기지 않았을 때", { travelled: 40 }],
    ["빈 곳이 최소 크기보다 작을 때", { min: { w: 500, h: 150 } }],
  ])("%s는 자유롭게 놓는다", (_, over) => {
    expect(moveLanding(drag(over))).toEqual({ kind: "free" });
  });
});

const ratio = (at: Rect): Rect => rect(at.x / AREA.w, at.y / AREA.h, at.w / AREA.w, at.h / AREA.h);
const canvasOf = (rects: ReadonlyMap<WindowId, Rect>): CanvasPlacement => ({ rects: Object.fromEntries([...rects].map(([id, at]) => [id, ratio(at)])), order: [...rects.keys()] });
const DRAGGED = windowId("dragged");
const FROM = rect(0, 304, 296, 296);
const OTHERS = new Map<WindowId, Rect>([[TOP, rect(0, 0, 296, 296)]]);
const START = canvasOf(new Map([...OTHERS, [DRAGGED, FROM]]));
const land = (landing: Parameters<typeof landedCanvas>[0]["landing"]) => landedCanvas({ canvas: START, landing, dragged: DRAGGED, from: FROM, moved: rect(10, 310, 296, 296), others: OTHERS, area: AREA });

describe("놓은 결과", () => {
  test("자리를 바꾸면 두 창의 자리와 크기가 서로 바뀐다", () => {
    const { rects } = land({ kind: "swap", target: TOP });
    expect(rects[DRAGGED]).toEqual(START.rects[TOP]);
    expect(rects[TOP]).toEqual(START.rects[DRAGGED]);
  });

  test("떨어진 빈 곳에 맞추면 떠난 자리를 꼭 맞는 옆 창이 메운다", () => {
    const { rects } = land({ kind: "fill", rect: rect(600, 0, 400, 600) });
    expect(rects[DRAGGED]).toEqual(ratio(rect(600, 0, 400, 600)));
    expect(rects[TOP]).toEqual(ratio(rect(0, 0, 296, 600)));
  });

  test("원래 자리와 겹치는 빈 곳에 맞추면 옆 창은 그대로다", () => {
    const { rects } = land({ kind: "fill", rect: rect(0, 304, 1000, 296) });
    expect(rects[TOP]).toEqual(START.rects[TOP]);
  });
});
