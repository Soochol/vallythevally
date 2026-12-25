import { describe, expect, test } from "vitest";
import { windowId } from "../kinds";
import type { Rect } from "../placement";
import { area } from "./testing";
import { emptyRectAt, fillVacancy } from "./vacancy";

const ROOM = area(1008, 608);
const SMALL = { w: 100, h: 100 };
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const layout = (entries: Record<string, Rect>) => new Map(Object.entries(entries).map(([id, value]) => [windowId(id), value]));
const filled = (vacated: Rect, entries: Record<string, Rect>) => {
  const result = fillVacancy(vacated, layout(entries));
  return result && Object.fromEntries(result);
};

describe("빈 사각형", () => {
  const others = [rect(0, 0, 500, 608), rect(508, 0, 500, 300)];

  test("창과 간격을 둔 가장 넓은 빈 곳을 준다", () => {
    expect(emptyRectAt({ x: 700, y: 450 }, others, ROOM, SMALL)).toEqual(rect(508, 308, 500, 300));
  });

  test("창이 없으면 작업 영역 전체다", () => {
    expect(emptyRectAt({ x: 1, y: 1 }, [], ROOM, SMALL)).toEqual(rect(0, 0, 1008, 608));
  });

  test("창 위나 창 사이 간격에서는 빈 곳이 없다", () => {
    expect(emptyRectAt({ x: 100, y: 100 }, others, ROOM, SMALL)).toBeNull();
    expect(emptyRectAt({ x: 504, y: 450 }, others, ROOM, SMALL)).toBeNull();
  });

  test("ㄴ자 빈 곳에서는 더 넓은 쪽을 고른다", () => {
    expect(emptyRectAt({ x: 900, y: 500 }, [rect(0, 0, 800, 300)], ROOM, SMALL)).toEqual(rect(0, 308, 1008, 300));
  });

  test("최소 크기를 담지 못하면 주지 않고 더 좁아도 담는 곳이 있으면 그곳을 준다", () => {
    expect(emptyRectAt({ x: 700, y: 450 }, others, ROOM, { w: 501, h: 100 })).toBeNull();
    expect(emptyRectAt({ x: 900, y: 500 }, [rect(0, 0, 800, 300)], ROOM, { w: 100, h: 400 })).toEqual(rect(808, 0, 200, 608));
  });
});

describe("떠난 자리 메우기", () => {
  const hole = rect(0, 0, 500, 608);

  test("한 창이 변에 꼭 맞으면 그 창이 늘어난다", () => {
    expect(filled(hole, { b: rect(508, 0, 500, 608) })).toEqual({ b: rect(0, 0, 1008, 608) });
  });

  test("여러 창이 빈틈없이 꼭 맞으면 모두 늘어난다", () => {
    expect(filled(hole, { top: rect(508, 0, 500, 300), low: rect(508, 308, 500, 300) })).toEqual({ top: rect(0, 0, 1008, 300), low: rect(0, 308, 1008, 300) });
  });

  test("오른쪽, 왼쪽, 위, 아래 순서로 메운다", () => {
    const middle = rect(308, 208, 300, 200);
    const around = { up: rect(308, 0, 300, 200), down: rect(308, 416, 300, 192), left: rect(0, 208, 300, 200), right: rect(616, 208, 300, 200) };
    expect(filled(middle, around)).toEqual({ right: rect(308, 208, 608, 200) });
    const { right: _right, ...withoutRight } = around;
    expect(filled(middle, withoutRight)).toEqual({ left: rect(0, 208, 608, 200) });
    const { left: _left, ...vertical } = withoutRight;
    expect(filled(middle, vertical)).toEqual({ up: rect(308, 0, 300, 408) });
    expect(filled(middle, { down: around.down })).toEqual({ down: rect(308, 208, 300, 400) });
  });

  test("길이가 다르면 메우지 않는다", () => {
    expect(filled(hole, { short: rect(508, 0, 500, 400) })).toBeNull();
    expect(filled(rect(0, 0, 500, 300), { long: rect(508, 0, 500, 608) })).toBeNull();
    expect(filled(hole, { top: rect(508, 0, 500, 200), low: rect(508, 308, 500, 300) })).toBeNull();
  });

  test("떠난 자리에 다른 창이 겹쳐 있으면 메우지 않는다", () => {
    expect(filled(hole, { b: rect(508, 0, 500, 608), over: rect(100, 100, 200, 200) })).toBeNull();
  });

  test("맞닿은 창이 없으면 메우지 않는다", () => {
    expect(filled(hole, { far: rect(600, 0, 408, 608) })).toBeNull();
    expect(filled(hole, {})).toBeNull();
  });
});

test("넓은 화면에서 저장 비율만큼 벌어진 옆 창들도 떠난 자리를 함께 메운다", () => {
  expect(filled(rect(0, 0, 1296, 1000), { watch: rect(1310.4, 0, 489.6, 495), screen: rect(1310.4, 505, 489.6, 495) })).toEqual({
    watch: rect(0, 0, 1800, 495),
    screen: rect(0, 505, 1800, 495),
  });
});
