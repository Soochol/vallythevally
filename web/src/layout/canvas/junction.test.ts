import { describe, expect, test } from "vitest";
import { windowId } from "../kinds";
import type { Rect } from "../placement";
import { findCanvasJunctions, grabJunction, linkedHandles } from "./junction";

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const layout = (entries: Record<string, Rect>) => new Map(Object.entries(entries).map(([id, value]) => [windowId(id), value]));
const cross = { tl: rect(0, 0, 500, 300), tr: rect(508, 0, 500, 300), bl: rect(0, 308, 500, 300), br: rect(508, 308, 500, 300) };
const tee = { a: rect(0, 0, 500, 608), b: rect(508, 0, 500, 300), c: rect(508, 308, 500, 300) };

describe("캔버스의 공통 모서리", () => {
  test("네 창이 만나는 곳을 하나로 찾고 넷의 마주 보는 모서리를 함께 바꾼다", () => {
    const found = findCanvasJunctions(layout(cross));
    expect(found).toHaveLength(1);
    expect(found[0]!.center).toEqual({ x: 504, y: 304 });
    expect(Object.fromEntries(linkedHandles(grabJunction(found[0]!, found[0]!.center).corner.edges))).toEqual({ tl: "se", tr: "sw", bl: "ne", br: "nw" });
  });

  test("T자로 만나는 세 창도 찾고 큰 창은 맞닿은 변만 바꾼다", () => {
    const found = findCanvasJunctions(layout(tee));
    expect(found).toHaveLength(1);
    expect(Object.fromEntries(linkedHandles(grabJunction(found[0]!, found[0]!.center).corner.edges))).toEqual({ a: "e", b: "sw", c: "nw" });
  });

  test("Alt를 누르면 가리킨 쪽 창 하나만 바꾼다", () => {
    const [junction] = findCanvasJunctions(layout(cross));
    expect(grabJunction(junction!, { x: 510, y: 298 }).near).toMatchObject({ window: "tr", handle: "sw" });
    const [side] = findCanvasJunctions(layout(tee));
    expect(grabJunction(side!, { x: 499, y: 304 }).near).toMatchObject({ window: "a", handle: "e" });
    expect(grabJunction(side!, { x: 510, y: 310 }).near).toMatchObject({ window: "c", handle: "nw" });
  });

  test("두 창만 맞닿거나 떨어져 있거나 다른 창이 덮은 곳은 공통 모서리가 아니다", () => {
    expect(findCanvasJunctions(layout({ tl: cross.tl, tr: cross.tr }))).toEqual([]);
    expect(findCanvasJunctions(layout({ tl: cross.tl, br: cross.br }))).toEqual([]);
    expect(findCanvasJunctions(layout({ ...cross, over: rect(400, 200, 220, 220) }))).toEqual([]);
  });

  test("2×3 배치에서는 모서리가 둘이다", () => {
    const grid = Object.fromEntries([0, 1, 2].flatMap((column) => [0, 1].map((row) => [`w${column}${row}`, rect(column * 308, row * 308, 300, 300)])));
    expect(findCanvasJunctions(layout(grid)).map(({ center }) => center)).toEqual([{ x: 304, y: 304 }, { x: 612, y: 304 }]);
  });
});
