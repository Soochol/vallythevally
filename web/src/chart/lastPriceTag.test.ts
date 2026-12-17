import { expect, test } from "vitest";
import { lastPriceColor } from "./lastPriceTag";

const TOKENS = { up: "#B61E31", down: "#1453BD", candleUp: "#F84B54", candleDown: "#3689F7" };

test("현재가 표시는 캔들색 대신 글자를 얹을 수 있는 방향색을 쓰고 선 모양의 색은 그대로 둔다", () => {
  expect(lastPriceColor(TOKENS.candleUp, TOKENS)).toBe(TOKENS.up);
  expect(lastPriceColor(TOKENS.candleDown, TOKENS)).toBe(TOKENS.down);
  expect(lastPriceColor("#16181C", TOKENS)).toBe("#16181C");
});
