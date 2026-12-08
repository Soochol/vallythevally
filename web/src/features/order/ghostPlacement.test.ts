import { expect, test } from "vitest";
import { ghostTransform } from "./ghostPlacement";

const VIEWPORT = { width: 1440, height: 900 };

test("끌기 미리보기는 포인터의 오른쪽 아래에 붙는다", () => {
  expect(ghostTransform(200, 300, VIEWPORT)).toBe("translate3d(200px, 300px, 0) translate(10px, 10px)");
});

test("화면 오른쪽·아래 끝에서는 포인터의 반대편으로 넘어간다", () => {
  expect(ghostTransform(1400, 880, VIEWPORT)).toBe("translate3d(1400px, 880px, 0) translate(calc(-100% - 10px), calc(-100% - 10px))");
});

test("화면이 좁아 어느 쪽에도 다 들어가지 않으면 왼쪽 절반에서는 넘기지 않는다", () => {
  expect(ghostTransform(40, 20, { width: 300, height: 60 })).toBe("translate3d(40px, 20px, 0) translate(10px, 10px)");
});
