import { expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { framesWithoutGap } from "./frameEdges";

const edged = (first: Rect, second: Rect, layers: [number, number] = [1, 2]) =>
  [...framesWithoutGap(new Map([[windowId("a"), first], [windowId("b"), second]]), new Map([[windowId("a"), layers[0]], [windowId("b"), layers[1]]]))];

const left: Rect = { x: 0, y: 0, w: 100, h: 100 };

test("6px 틈이 있는 창에는 가장자리를 두지 않는다", () => {
  expect(edged(left, { x: 106, y: 0, w: 100, h: 100 })).toEqual([]);
  expect(edged(left, { x: 0, y: 106, w: 100, h: 100 })).toEqual([]);
});

test("겹치거나 맞붙은 창은 위에 있는 쪽에만 가장자리를 둔다", () => {
  expect(edged(left, { x: 50, y: 50, w: 100, h: 100 })).toEqual(["b"]);
  expect(edged(left, { x: 100, y: 0, w: 100, h: 100 })).toEqual(["b"]);
  expect(edged(left, { x: 50, y: 50, w: 100, h: 100 }, [2, 1])).toEqual(["a"]);
});

test("아래 창을 전부 가린 창은 구분할 경계가 없어 가장자리를 두지 않는다", () => {
  expect(edged({ x: 10, y: 10, w: 50, h: 50 }, left)).toEqual([]);
  expect(edged(left, { x: 10, y: 10, w: 50, h: 50 })).toEqual(["b"]);
});
