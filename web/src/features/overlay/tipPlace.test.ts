import { expect, test } from "vitest";
import { circleRect, placeTip, pointRect } from "./tipPlace";

const VIEWPORT = { width: 1000, height: 600 };
const BOX = { width: 200, height: 80 };

test("포인터 풍선은 오른쪽 아래에 뜨고 화면 끝에서는 반대쪽으로 뒤집는다", () => {
  expect(placeTip(pointRect(100, 100), BOX, VIEWPORT, "pointer")).toMatchObject({ left: 114, top: 114 });
  expect(placeTip(pointRect(990, 590), BOX, VIEWPORT, "pointer")).toMatchObject({ left: 776, top: 496 });
});

test("점 옆 풍선은 점의 높이에 가운데를 맞추고 점 쪽에서 부푼다", () => {
  expect(placeTip(circleRect(300, 200, 10), BOX, VIEWPORT, "right-center")).toEqual({ left: 318, top: 160, originX: 0, originY: 40 });
});

test("위에 뜨는 풍선은 가운데를 맞추고 정한 범위 밖으로 나가지 않는다", () => {
  const bar = { left: 105, right: 105, top: 300, bottom: 320 };
  expect(placeTip(bar, BOX, VIEWPORT, "top-center")).toMatchObject({ left: 8, top: 212 });
  expect(placeTip(bar, BOX, VIEWPORT, "top-center", { left: 100, right: 700, top: 300, bottom: 320 })).toMatchObject({ left: 100, originX: 5 });
});
