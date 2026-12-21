import { expect, test } from "vitest";
import { captionOffset } from "./DockDropPreview";

const workspaceBox = (preview: { x: number; y: number; w: number; h: number }, caption: { w: number; h: number }, area: { w: number; h: number }, border = 2) => {
  const { left, top } = captionOffset(preview, caption, area, border);
  return { x: preview.x + border + left, y: preview.y + border + top, right: preview.x + border + left + caption.w, bottom: preview.y + border + top + caption.h };
};

test("일반 묶음에서는 가로 가운데와 위쪽 12px 안쪽에 놓인다", () => {
  const area = { w: 1310, h: 808 };
  const preview = { x: 400, y: 100, w: 500, h: 600 };
  const caption = { w: 220, h: 52 };
  const offset = captionOffset(preview, caption, area);
  expect(offset).toEqual({ left: 138, top: 10 });
  expect(workspaceBox(preview, caption, area)).toEqual({ x: 540, y: 112, right: 760, bottom: 164 });
});

test("오른쪽 아래 좁고 낮은 묶음에서도 작업 영역 8px 안쪽으로 밀려 잘리지 않는다", () => {
  const area = { w: 1310, h: 808 };
  const preview = { x: 1110, y: 700, w: 200, h: 108 };
  const caption = { w: 260, h: 110 };
  const box = workspaceBox(preview, caption, area);
  expect(box.x).toBe(1042);
  expect(box.right).toBe(1302);
  expect(box.y).toBe(690);
  expect(box.bottom).toBe(800);
});

test("왼쪽 아래 좁은 묶음에서는 왼쪽 8px 안쪽으로 들어온다", () => {
  const area = { w: 1310, h: 808 };
  const preview = { x: 0, y: 688, w: 180, h: 120 };
  const caption = { w: 260, h: 72 };
  const box = workspaceBox(preview, caption, area);
  expect(box.x).toBe(8);
  expect(box.right).toBe(268);
  expect(box.y).toBe(700);
  expect(box.bottom).toBe(772);
});

test("화면 전체 미리보기에서는 작업 영역 상단 가운데에 놓인다", () => {
  const area = { w: 1310, h: 808 };
  const preview = { x: 0, y: 0, w: 1310, h: 808 };
  const caption = { w: 260, h: 74 };
  const box = workspaceBox(preview, caption, area);
  expect(box.x).toBe(525);
  expect(box.y).toBe(12);
  expect(box.right).toBe(785);
  expect(box.bottom).toBe(86);
});

test("작업 영역이 안내 상자보다 작으면 작업 영역 가운데에 맞춘다", () => {
  const area = { w: 200, h: 80 };
  const preview = { x: 0, y: 0, w: 200, h: 80 };
  const caption = { w: 220, h: 100 };
  const box = workspaceBox(preview, caption, area);
  expect(box.x).toBe(-10);
  expect(box.y).toBe(-10);
});
