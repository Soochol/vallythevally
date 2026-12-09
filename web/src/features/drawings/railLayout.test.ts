import { describe, expect, test } from "vitest";
import { railSlotCount, scrollOverflow } from "./DrawingToolbar";

describe("드로잉 막대 칸 수", () => {
  test("묶음 6, 모드 2, 고정 도구 0/4/36개에서 14/18/50을 반환한다", () => {
    expect(railSlotCount({ groups: 6, modes: 2, pinned: 0 })).toBe(14);
    expect(railSlotCount({ groups: 6, modes: 2, pinned: 4 })).toBe(18);
    expect(railSlotCount({ groups: 6, modes: 2, pinned: 36 })).toBe(50);
  });
});

describe("드로잉 막대 스크롤 가장자리", () => {
  test("넘치지 않음, 맨 위, 가운데, 맨 아래 네 경우를 구분한다", () => {
    expect(scrollOverflow({ scrollTop: 0, clientHeight: 500, scrollHeight: 500 })).toBe("");
    expect(scrollOverflow({ scrollTop: 0, clientHeight: 300, scrollHeight: 500 })).toBe("down");
    expect(scrollOverflow({ scrollTop: 100, clientHeight: 300, scrollHeight: 500 })).toBe("up down");
    expect(scrollOverflow({ scrollTop: 200, clientHeight: 300, scrollHeight: 500 })).toBe("up");
  });

  test("1px 이하 소수점 오차는 넘침으로 치지 않는다", () => {
    expect(scrollOverflow({ scrollTop: 1, clientHeight: 499, scrollHeight: 500 })).toBe("");
    expect(scrollOverflow({ scrollTop: 0, clientHeight: 499, scrollHeight: 500 })).toBe("");
  });
});
