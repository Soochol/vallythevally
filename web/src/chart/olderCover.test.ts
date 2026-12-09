import { describe, expect, test } from "vitest";
import { LOAD_OLDER_MIN, MAX_HELD_BARS, olderCover, olderPageLimit, type OlderCoverInput } from "./olderCover";

const scaleAt = (range: { from: number; to: number } | null, firstIndex = 0) =>
  ({ getVisibleLogicalRange: () => range, timeToIndex: () => firstIndex }) as unknown as OlderCoverInput["scale"];

const held = (count: number) => Array.from({ length: count }, (_, i) => ({ t: i + 1 }));

const cover = (from: number, to: number, count = 500, hasOlder = true, firstIndex = 0) =>
  olderCover({ scale: scaleAt({ from, to }, firstIndex), bars: held(count), hasOlder });

describe("olderCover", () => {
  test("왼쪽 빈 봉에 한 화면 폭 여유를 더한다", () => {
    expect(cover(-1222, 505)).toBe(1727 + 1222);
    expect(cover(100, 300)).toBe(100);
  });

  test("여유가 한 화면 폭 이상이면 받지 않는다", () => {
    expect(cover(200, 400)).toBe(0);
    expect(cover(365, 500)).toBe(0);
  });

  test("좁은 화면은 최소 50봉 여유를 둔다", () => {
    expect(cover(10, 40)).toBe(LOAD_OLDER_MIN - 10);
    expect(cover(LOAD_OLDER_MIN, 80)).toBe(0);
  });

  test("소수 범위는 올림한다", () => {
    expect(cover(-0.5, 99.5)).toBe(101);
  });

  test("보유 상한에 닿으면 선요청 없이 보이는 빈 곳만 채운다", () => {
    expect(cover(10, 1000, MAX_HELD_BARS)).toBe(0);
    expect(cover(-30, 1000, MAX_HELD_BARS)).toBe(30);
  });

  test("더 받을 봉이 없거나 범위를 모르면 0이다", () => {
    expect(cover(-100, 100, 500, false)).toBe(0);
    expect(olderCover({ scale: scaleAt(null), bars: held(500), hasOlder: true })).toBe(0);
    expect(cover(-100, 100, 0)).toBe(0);
  });

  test("비교선이 앞선 시각을 가지면 첫 봉의 자리를 원점으로 잰다", () => {
    expect(cover(1000 - 1222, 1000 + 505, 500, true, 1000)).toBe(cover(-1222, 505));
    expect(cover(1200, 1400, 500, true, 1000)).toBe(0);
  });
});

test("olderPageLimit은 남은 봉 수를 500~1000으로 맞춘다", () => {
  expect([1, 500, 730.2, 5000].map(olderPageLimit)).toEqual([500, 500, 731, 1000]);
});
