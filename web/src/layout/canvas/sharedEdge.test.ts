import { describe, expect, test } from "vitest";
import { windowId, type WindowId } from "../kinds";
import type { Rect } from "../placement";
import { countOverlaps, toPx, toRatio, WINDOW_GAP, type Size } from "./geometry";
import { resizeShared, sharedEdge } from "./sharedEdge";
import type { Offset, ResizeHandle } from "./snap";
import { area, expectInside, expectRectClose } from "./testing";

const ROOM = area(1008, 608);
const MIN: Size = { w: 100, h: 100 };

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const layout = (entries: Record<string, Rect>) => new Map(Object.entries(entries).map(([id, value]) => [windowId(id), value]));
const id = windowId;

function drag(rects: ReadonlyMap<WindowId, Rect>, grabbed: string, handle: ResizeHandle, offset: Offset, mins: Record<string, Size> = {}) {
  const result = resizeShared({ rects, grabbed: id(grabbed), handle, offset, minSizeOf: (window) => mins[window] ?? MIN, area: ROOM });
  return { ...result, after: new Map([...rects, ...result.rects]) };
}

const tee = layout({ a: rect(0, 0, 500, 608), b: rect(508, 0, 500, 300), c: rect(508, 308, 500, 300) });
const cross = layout({ tl: rect(0, 0, 500, 300), tr: rect(508, 0, 500, 300), bl: rect(0, 308, 500, 300), br: rect(508, 308, 500, 300) });

describe("한 경계에 셋이 걸린 T자 배치", () => {
  test("왼쪽 큰 창의 오른쪽 변을 끌면 오른쪽 두 창이 같은 양만큼 줄어든다", () => {
    const { after, atMinimum } = drag(tee, "a", "e", { x: 50, y: 0 });
    expectRectClose(after.get(id("a")), rect(0, 0, 550, 608));
    expectRectClose(after.get(id("b")), rect(558, 0, 450, 300));
    expectRectClose(after.get(id("c")), rect(558, 308, 450, 300));
    expect(atMinimum).toBe(false);
  });

  test("오른쪽 위 창의 왼쪽 변을 끌어도 같은 경계의 아래 창이 함께 움직인다", () => {
    const { after } = drag(tee, "b", "w", { x: -50, y: 0 });
    expectRectClose(after.get(id("a")), rect(0, 0, 450, 608));
    expectRectClose(after.get(id("b")), rect(458, 0, 550, 300));
    expectRectClose(after.get(id("c")), rect(458, 308, 550, 300));
  });

  test("어느 한 창이 최소 크기에 닿으면 모두 거기서 멈춘다", () => {
    const { after, atMinimum } = drag(tee, "a", "e", { x: 50, y: 0 }, { c: { w: 480, h: 100 } });
    expectRectClose(after.get(id("a")), rect(0, 0, 520, 608));
    expectRectClose(after.get(id("b")), rect(528, 0, 480, 300));
    expectRectClose(after.get(id("c")), rect(528, 308, 480, 300));
    expect(atMinimum).toBe(true);
  });

  test("이미 최소보다 작게 그려진 창이 걸리면 그 방향으로는 더 줄지 않는다", () => {
    const squeezed = layout({ a: rect(0, 0, 920, 608), b: rect(928, 0, 80, 608) });
    const shrinking = drag(squeezed, "a", "e", { x: 40, y: 0 });
    expect(shrinking.rects.size).toBe(0);
    expect(shrinking.atMinimum).toBe(true);
    expectRectClose(drag(squeezed, "a", "e", { x: -40, y: 0 }).after.get(id("b")), rect(888, 0, 120, 608));
  });
});

describe("십자로 만나는 넷", () => {
  test("변을 끌면 그 변에 걸쳐 맞닿은 창만 함께 움직인다", () => {
    const { rects, after } = drag(cross, "tl", "e", { x: 40, y: 0 });
    expect([...rects.keys()].sort()).toEqual([id("tl"), id("tr")]);
    expectRectClose(after.get(id("tr")), rect(548, 0, 460, 300));
  });

  test("교차점 쪽 모서리를 끌면 넷이 함께 움직여 겹치지 않는다", () => {
    const { after } = drag(cross, "tl", "se", { x: 40, y: 30 });
    expectRectClose(after.get(id("tl")), rect(0, 0, 540, 330));
    expectRectClose(after.get(id("tr")), rect(548, 0, 460, 330));
    expectRectClose(after.get(id("bl")), rect(0, 338, 540, 270));
    expectRectClose(after.get(id("br")), rect(548, 338, 460, 270));
  });

  test("아래가 한 창인 배치의 모서리는 두 경계를 각각 옮긴다", () => {
    const { after } = drag(layout({ tl: rect(0, 0, 500, 300), tr: rect(508, 0, 500, 300), low: rect(0, 308, 1008, 300) }), "tl", "se", { x: 40, y: 30 });
    expectRectClose(after.get(id("tl")), rect(0, 0, 540, 330));
    expectRectClose(after.get(id("tr")), rect(548, 0, 460, 330));
    expectRectClose(after.get(id("low")), rect(0, 338, 1008, 270));
  });
});

test("넓은 화면에서 저장 비율만큼 벌어진 틈의 창도 벌어진 틈 그대로 함께 움직인다", () => {
  const wide = layout({ chart: rect(0, 0, 1296, 1000), watch: rect(1310.4, 0, 489.6, 495), screen: rect(1310.4, 505, 489.6, 495) });
  const { after } = drag(wide, "chart", "e", { x: -100, y: 0 });
  expectRectClose(after.get(id("chart")), rect(0, 0, 1196, 1000));
  expectRectClose(after.get(id("watch")), rect(1210.4, 0, 589.6, 495));
  expectRectClose(after.get(id("screen")), rect(1210.4, 505, 589.6, 495));
});

test("간격 없이 붙인 창은 간격 없이 함께 움직인다", () => {
  const { after } = drag(layout({ a: rect(0, 0, 500, 608), b: rect(500, 0, 508, 608) }), "a", "e", { x: 30, y: 0 });
  expectRectClose(after.get(id("b")), rect(530, 0, 478, 608));
});

test("경계를 8px 이하만 함께 쓰는 창도 함께 움직여 겹치지 않는다", () => {
  const rects = layout({ a: rect(0, 0, 1005, 726), b: rect(0, 734, 403, 174), c: rect(411, 734, 594, 174), d: rect(1013, 0, 595, 713), e: rect(1013, 721, 595, 187) });
  const { rects: moved } = resizeShared({ rects, grabbed: id("a"), handle: "e", offset: { x: 241, y: 0 }, minSizeOf: () => MIN, area: area(1608, 908) });
  expect(countOverlaps([...new Map([...rects, ...moved]).values()])).toBe(0);
});

test.each([[600, 1300], [640, 1000], [500, 1400]])("높이 %i에서 8px 틈으로 맞춘 창은 높이 %i 화면에서도 벌어진 틈 그대로 함께 움직인다", (low, high) => {
  const half = (low - 8) / 2;
  const top = toRatio(rect(0, 0, 1600, half), area(1600, low));
  const bottom = toRatio(rect(0, half + 8, 1600, half), area(1600, low));
  const rects = layout({ top: toPx(top, area(1600, high)), bottom: toPx(bottom, area(1600, high)) });
  const gapOf = (shown: ReadonlyMap<WindowId, Rect>) => shown.get(id("bottom"))!.y - shown.get(id("top"))!.h;
  const { rects: moved } = resizeShared({ rects, grabbed: id("top"), handle: "s", offset: { x: 0, y: 60 }, minSizeOf: () => MIN, area: area(1600, high) });
  expect([...moved.keys()].sort()).toEqual([id("bottom"), id("top")]);
  expect(gapOf(new Map([...rects, ...moved]))).toBeCloseTo(gapOf(rects), 6);
});

test.each([[1280, 640], [1920, 1000], [3440, 1300]])("%i×%i 화면에서 긴 변의 3%%만큼 띄워 놓은 창은 함께 움직이지 않는다", (width, height) => {
  const wide = Math.round(width * 0.03);
  const tall = Math.round(height * 0.03);
  const rects = layout({ a: rect(0, 0, width / 2, height / 2), right: rect(width / 2 + wide, 0, width / 2 - wide, height / 2), under: rect(0, height / 2 + tall, width / 2, height / 2 - tall) });
  expect(sharedEdge(rects, id("a"), "e")).toEqual({ x: null, y: null });
  expect(sharedEdge(rects, id("a"), "s")).toEqual({ x: null, y: null });
});

test("떨어진 창과 모서리만 스치는 창은 묶이지 않는다", () => {
  const apart = layout({ a: rect(0, 0, 500, 300), far: rect(540, 0, 400, 300), corner: rect(508, 300, 400, 300) });
  expect(sharedEdge(apart, id("a"), "e")).toEqual({ x: null, y: null });
  expect([...drag(apart, "a", "e", { x: 20, y: 0 }).rects.keys()]).toEqual([id("a")]);
});

test("공유 경계는 양쪽 창을 나눠 알려 준다", () => {
  const { x, y } = sharedEdge(tee, id("c"), "w");
  expect(y).toBeNull();
  expect(x?.before).toEqual([id("a")]);
  expect([...(x?.after ?? [])].sort()).toEqual([id("b"), id("c")]);
});

function seeded(seed: number) {
  let state = seed;
  return (n: number) => (state = (state * 1103515245 + 12345) % 2 ** 31) % n;
}

function tiled(int: (n: number) => number): Map<WindowId, Rect> {
  const boxes: Rect[] = [rect(0, 0, ROOM.w, ROOM.h)];
  for (let cut = 0; cut < 7; cut++) {
    const index = int(boxes.length);
    const box = boxes[index]!;
    const row = int(2) === 0;
    const along = row ? box.w : box.h;
    const lead = (along - WINDOW_GAP) / 2;
    if (lead < MIN.w) continue;
    boxes.splice(index, 1, row ? { ...box, w: lead } : { ...box, h: lead }, row ? { ...box, x: box.x + lead + WINDOW_GAP, w: lead } : { ...box, y: box.y + lead + WINDOW_GAP, h: lead });
  }
  return new Map(boxes.map((box, index) => [id(`w${index}`), box]));
}

const inflatedArea = (rects: ReadonlyMap<WindowId, Rect>) => [...rects.values()].reduce((sum, { w, h }) => sum + (w + WINDOW_GAP) * (h + WINDOW_GAP), 0);

test("빈틈없이 나눈 배치는 어떤 변과 모서리를 끌어도 겹침도 새 틈도 없고 최소 크기를 지킨다", () => {
  const handles: readonly ResizeHandle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
  const int = seeded(7);
  for (let trial = 0; trial < 600; trial++) {
    const rects = tiled(int);
    const ids = [...rects.keys()];
    const grabbed = ids[int(ids.length)]!;
    const handle = handles[int(handles.length)]!;
    const offset = { x: int(900) - 450, y: int(600) - 300 };
    const box = rects.get(grabbed)!;
    const linked = sharedEdge(rects, grabbed, handle);
    const onAreaEdge = (handle.includes("w") && box.x === 0) || (handle.includes("e") && box.x + box.w === ROOM.w) || (handle.includes("n") && box.y === 0) || (handle.includes("s") && box.y + box.h === ROOM.h);
    if (onAreaEdge || (!linked.x && !linked.y)) continue;
    const { after } = drag(rects, grabbed, handle, offset);
    expect(countOverlaps([...after.values()]), `trial ${trial}`).toBe(0);
    expect(inflatedArea(after), `trial ${trial}`).toBeCloseTo((ROOM.w + WINDOW_GAP) * (ROOM.h + WINDOW_GAP), 3);
    for (const value of after.values()) {
      expectInside(value, ROOM);
      expect(value.w).toBeGreaterThanOrEqual(MIN.w - 1e-6);
      expect(value.h).toBeGreaterThanOrEqual(MIN.h - 1e-6);
    }
  }
});
