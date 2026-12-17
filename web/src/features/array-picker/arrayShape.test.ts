import { expect, test } from "vitest";
import { arrayNote } from "./arrayShape";

test("가려지는 것이 있으면 스크롤보다 먼저 알린다", () => {
  expect(arrayNote("3종목", { horizontal: true, vertical: true })).toBe("3종목이 가려집니다. 다시 늘리면 돌아옵니다.");
  expect(arrayNote("2그룹", { horizontal: false, vertical: false })).toBe("2그룹이 가려집니다. 다시 늘리면 돌아옵니다.");
});

test("가려지는 것이 없으면 어느 쪽으로 스크롤하는지 알린다", () => {
  expect(arrayNote(null, { horizontal: true, vertical: true })).toBe("지금 창 크기에서는 가로와 세로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: true, vertical: false })).toBe("지금 창 크기에서는 가로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: false, vertical: true })).toBe("지금 창 크기에서는 세로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: false, vertical: false })).toBe("지금 창에 다 들어갑니다.");
});
