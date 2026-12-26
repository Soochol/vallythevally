import { expect, test } from "vitest";
import { swatchIndexAfterKey, swatchIndexOfLink } from "./linkSwatchKeys";

test("끔은 0번, 그룹 열 개는 1~10번이다", () => {
  expect(swatchIndexOfLink(null)).toBe(0);
  expect(swatchIndexOfLink("a")).toBe(1);
  expect(swatchIndexOfLink("j")).toBe(10);
});

test("좌우는 색 견본 안에서 끝에 멈추고 상하는 1↔6 … 5↔10로 줄을 옮긴다", () => {
  expect(swatchIndexAfterKey(10, "ArrowRight")).toBe(10);
  expect(swatchIndexAfterKey(1, "ArrowLeft")).toBe(1);
  expect(swatchIndexAfterKey(1, "ArrowRight")).toBe(2);
  expect(swatchIndexAfterKey(5, "ArrowRight")).toBe(6);
  expect([1, 2, 3, 4, 5].map((i) => swatchIndexAfterKey(i, "ArrowDown"))).toEqual([6, 7, 8, 9, 10]);
  expect([6, 7, 8, 9, 10].map((i) => swatchIndexAfterKey(i, "ArrowUp"))).toEqual([1, 2, 3, 4, 5]);
  expect(swatchIndexAfterKey(3, "ArrowUp")).toBe(3);
});

test("둘째 줄에서 아래로 가면 아래 줄의 연동 끄기로, 연동 끄기에서 위로 가면 둘째 줄로 간다", () => {
  expect([6, 7, 8, 9, 10].map((i) => swatchIndexAfterKey(i, "ArrowDown"))).toEqual([0, 0, 0, 0, 0]);
  expect(swatchIndexAfterKey(0, "ArrowUp")).toBe(6);
  expect(swatchIndexAfterKey(0, "ArrowDown")).toBe(0);
  expect(swatchIndexAfterKey(0, "ArrowLeft")).toBe(0);
  expect(swatchIndexAfterKey(0, "ArrowRight")).toBe(0);
});

test("Home은 1, End는 연동 끄기이고 숫자 1~9와 0은 1~10번 견본으로 가며 다른 키는 무시한다", () => {
  expect(swatchIndexAfterKey(4, "Home")).toBe(1);
  expect(swatchIndexAfterKey(4, "End")).toBe(0);
  expect(swatchIndexAfterKey(0, "3")).toBe(3);
  expect(swatchIndexAfterKey(0, "0")).toBe(10);
  expect(swatchIndexAfterKey(0, "c")).toBeNull();
  expect(swatchIndexAfterKey(0, "Enter")).toBeNull();
  expect(swatchIndexAfterKey(0, "Escape")).toBeNull();
});
