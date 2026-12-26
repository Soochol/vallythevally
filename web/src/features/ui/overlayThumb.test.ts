import { expect, test } from "vitest";
import { overlayThumb, scrollTopForDrag } from "./overlayThumb";

test("내용이 다 들어가면 막대가 없다", () => {
  expect(overlayThumb({ scrollTop: 0, scrollHeight: 200, clientHeight: 200 })).toBeNull();
  expect(overlayThumb({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 })).toBeNull();
});

test("막대 길이는 보이는 비율이고 끝까지 내리면 바닥에 닿는다", () => {
  expect(overlayThumb({ scrollTop: 0, scrollHeight: 800, clientHeight: 200 })).toEqual({ offset: 0, length: 50 });
  expect(overlayThumb({ scrollTop: 600, scrollHeight: 800, clientHeight: 200 })).toEqual({ offset: 150, length: 50 });
});

test("목록이 아주 길어도 잡을 수 있는 길이를 남긴다", () => {
  expect(overlayThumb({ scrollTop: 99_800, scrollHeight: 100_000, clientHeight: 200 })).toEqual({ offset: 176, length: 24 });
});

test("막대를 끝까지 끌면 목록도 끝까지 간다", () => {
  expect(scrollTopForDrag({ scrollTop: 0, scrollHeight: 800, clientHeight: 200 }, 0, 150)).toBe(600);
  expect(scrollTopForDrag({ scrollTop: 0, scrollHeight: 100_000, clientHeight: 200 }, 0, 176)).toBe(99_800);
});
