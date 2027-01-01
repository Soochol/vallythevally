import { expect, test } from "vitest";
import { arrayNote } from "./arrayShape";

test("가려지는 것이 있으면 스크롤보다 먼저 알린다", () => {
  expect(arrayNote("3종목", { horizontal: true, vertical: true }, "grow")).toBe("3종목이 가려집니다. 다시 늘리면 돌아옵니다.");
  expect(arrayNote("2그룹", { horizontal: false, vertical: false }, "grow")).toBe("2그룹이 가려집니다. 다시 늘리면 돌아옵니다.");
});

test("창이 배열에 맞게 커지면 커진다고 알리고 화면보다 크면 남는 스크롤 방향을 알린다", () => {
  expect(arrayNote(null, { horizontal: false, vertical: false }, "grow")).toBe("창이 배열에 맞게 커집니다.");
  expect(arrayNote(null, { horizontal: true, vertical: true }, "grow")).toBe("창이 화면만큼 커지고 가로와 세로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: true, vertical: false }, "grow")).toBe("창이 화면만큼 커지고 가로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: false, vertical: true }, "grow")).toBe("창이 화면만큼 커지고 세로로 스크롤합니다.");
});

test("가로 넘침이 창 넓힘이면 넓어짐 문구를 쓰고 가려짐 안내가 여전히 우선한다", () => {
  expect(arrayNote("1목록", { horizontal: true, vertical: true }, "widen")).toBe("1목록이 가려집니다. 다시 늘리면 돌아옵니다.");
  expect(arrayNote(null, { horizontal: true, vertical: true }, "widen")).toBe("창이 필요한 폭으로 넓어지고 세로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: true, vertical: false }, "widen")).toBe("창이 필요한 폭으로 넓어집니다.");
  expect(arrayNote(null, { horizontal: false, vertical: true }, "widen")).toBe("지금 창 크기에서는 세로로 스크롤합니다.");
  expect(arrayNote(null, { horizontal: false, vertical: false }, "widen")).toBe("지금 창에 다 들어갑니다.");
});
