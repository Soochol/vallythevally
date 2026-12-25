import { describe, expect, test } from "vitest";
import { countOverlaps } from "./canvas/geometry";
import { area, expectInside, expectRectClose } from "./canvas/testing";
import { layoutDock } from "./dock/geometry";
import { enlargedRects, enlargeShare } from "./enlarge";
import type { DockNode, Rect } from "./placement";
import { windowId } from "./kinds";

const ROOM = area(1008, 608);
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const layout = (rects: readonly Rect[]) => new Map(rects.map((value, index) => [`w${index}`, value]));

const overlapping = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;

function expectUsable(result: ReadonlyMap<string, Rect>, room = ROOM) {
  const rects = [...result.values()];
  rects.forEach((value, index) => {
    expectInside(value, room);
    expect(value.w).toBeGreaterThan(0);
    expect(value.h).toBeGreaterThan(0);
    rects.slice(index + 1).forEach((other) => expect(overlapping(value, other), JSON.stringify([value, other])).toBe(false));
  });
}

function expectOrderKept(before: ReadonlyMap<string, Rect>, after: ReadonlyMap<string, Rect>) {
  for (const [a, first] of before) {
    for (const [b, second] of before) {
      if (first.x + first.w <= second.x) expect(after.get(a)!.x + after.get(a)!.w).toBeLessThanOrEqual(after.get(b)!.x + 1e-6);
      if (first.y + first.h <= second.y) expect(after.get(a)!.y + after.get(a)!.h).toBeLessThanOrEqual(after.get(b)!.y + 1e-6);
    }
  }
}

const quad = layout([rect(0, 0, 500, 300), rect(508, 0, 500, 300), rect(0, 308, 500, 300), rect(508, 308, 500, 300)]);

test("차트는 다른 창보다 넓게 커진다", () => {
  expect(enlargeShare("chart")).toEqual({ w: 0.72, h: 0.76 });
  expect(enlargeShare("book")).toEqual({ w: 0.46, h: 0.76 });
});

describe("크게 보기", () => {
  test("누른 창이 몫만큼 커지고 나머지는 간격을 지키며 남은 곳으로 줄어든다", () => {
    const result = enlargedRects(quad, "w0", ROOM, { w: 0.72, h: 0.76 });
    const width = 1016 * 0.72 - 8;
    const height = 616 * 0.76 - 8;
    expectRectClose(result.get("w0"), rect(0, 0, width, height));
    expectRectClose(result.get("w1"), rect(width + 8, 0, 1008 - width - 8, height));
    expectRectClose(result.get("w2"), rect(0, height + 8, width, 608 - height - 8));
    expectRectClose(result.get("w3"), rect(width + 8, height + 8, 1008 - width - 8, 608 - height - 8));
  });

  test("이미 몫보다 큰 창은 남은 자리의 40%를 더 얻고, 다 차지한 축은 그대로다", () => {
    const wide = layout([rect(0, 0, 800, 608), rect(808, 0, 200, 608)]);
    const result = enlargedRects(wide, "w0", ROOM, { w: 0.72, h: 0.76 });
    const width = 808 + (1016 - 808) * 0.4 - 8;
    expectRectClose(result.get("w0"), rect(0, 0, width, 608));
    expectRectClose(result.get("w1"), rect(width + 8, 0, 1008 - width - 8, 608));
  });

  test("두 축을 다 차지한 창 하나는 그대로다", () => {
    expectRectClose(enlargedRects(layout([rect(0, 0, 1008, 608)]), "w0", ROOM, { w: 0.72, h: 0.76 }).get("w0"), rect(0, 0, 1008, 608));
  });

  test("겹친 입력은 떼어 놓고 누른 창을 키운다", () => {
    const stacked = layout([rect(100, 100, 400, 300), rect(200, 150, 400, 300), rect(150, 120, 300, 300)]);
    const result = enlargedRects(stacked, "w1", ROOM, { w: 0.46, h: 0.76 });
    expectUsable(result);
    const sizes = [...result.values()].map(({ w, h }) => w * h);
    expect(Math.max(...sizes)).toBe(sizes[1]);
  });

  test("화면 밖 입력도 안으로 들인다", () => {
    expectUsable(enlargedRects(layout([rect(-200, -50, 500, 300), rect(900, 500, 400, 300), rect(2000, 2000, 100, 100)]), "w0", ROOM, { w: 0.72, h: 0.76 }));
  });

  test("창 50개가 모두 같은 자리에 있어도 겹치지 않는다", () => {
    const pile = layout(Array.from({ length: 50 }, () => rect(200, 100, 400, 300)));
    expectUsable(enlargedRects(pile, "w25", ROOM, { w: 0.46, h: 0.76 }));
  });

  test("아주 작은 영역에서도 크기가 남는다", () => {
    const tiny = area(40, 30);
    expectUsable(enlargedRects(layout([rect(0, 0, 16, 30), rect(24, 0, 16, 30), rect(0, 0, 40, 30)]), "w0", tiny, { w: 0.72, h: 0.76 }), tiny);
  });

  test("도킹 나눔에서 온 입력도 겹침 없이 순서를 지킨다", () => {
    const group = (id: string): DockNode => ({ kind: "group", id, tabs: [windowId(id)], active: windowId(id) });
    const root: DockNode = {
      kind: "split",
      dir: "row",
      ratio: 0.6,
      first: { kind: "split", dir: "column", ratio: 0.5, first: group("g1"), second: { kind: "split", dir: "row", ratio: 0.4, first: group("g2"), second: group("g3") } },
      second: { kind: "split", dir: "column", ratio: 0.3, first: group("g4"), second: group("g5") },
    };
    const docked = new Map(layoutDock(root, ROOM, 4).groups.map(({ group: { id }, rect: value }) => [id, value]));
    docked.set("f1", rect(300, 200, 300, 200));
    const docks = new Map([...docked].filter(([id]) => id !== "f1"));
    for (const focus of docks.keys()) {
      const result = enlargedRects(docks, focus, ROOM, { w: 0.46, h: 0.76 });
      expectUsable(result);
      expectOrderKept(docks, result);
    }
    expectUsable(enlargedRects(docked, "f1", ROOM, { w: 0.46, h: 0.76 }));
  });

  test("무작위 입력에서 결과는 늘 영역 안에서 겹치지 않고, 겹치지 않던 입력은 순서를 지킨다", () => {
    let state = 11;
    const int = (n: number) => (state = (state * 1103515245 + 12345) % 2 ** 31) % n;
    for (let trial = 0; trial < 300; trial++) {
      const count = 1 + int(12);
      const loose = Array.from({ length: count }, () => rect(int(1200) - 100, int(800) - 100, 20 + int(500), 20 + int(400)));
      const apart = loose.reduce<Rect[]>((kept, value) => {
        const inside = value.x >= 0 && value.y >= 0 && value.x + value.w <= ROOM.w && value.y + value.h <= ROOM.h;
        return inside && countOverlaps([...kept, value]) === 0 && kept.every((other) => !overlapping(other, value)) ? [...kept, value] : kept;
      }, []);
      const share = int(2) === 0 ? { w: 0.72, h: 0.76 } : { w: 0.46, h: 0.76 };
      expectUsable(enlargedRects(layout(loose), `w${int(count)}`, ROOM, share));
      if (apart.length === 0) continue;
      const input = layout(apart);
      const result = enlargedRects(input, `w${int(apart.length)}`, ROOM, share);
      expectUsable(result);
      expectOrderKept(input, result);
    }
  });
});
