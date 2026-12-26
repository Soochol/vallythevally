import { expect, test } from "vitest";
import { labelPlace } from "./tradeLabels";

test("산 값은 점 왼쪽, 판 값은 점 오른쪽에 놓아 같은 날에도 겹치지 않는다", () => {
  expect(labelPlace("buy", 300, 80, 90, 600, 12)).toEqual({ left: 200, middle: 80 });
  expect(labelPlace("sell", 300, 78, 90, 600, 12)).toEqual({ left: 310, middle: 78 });
});

test("가장자리에서 잘리면 반대쪽에 놓고 한 줄 비켜 선다", () => {
  expect(labelPlace("buy", 40, 80, 90, 600, 12)).toEqual({ left: 50, middle: 92 });
  expect(labelPlace("sell", 580, 80, 90, 600, 12)).toEqual({ left: 480, middle: 68 });
});
