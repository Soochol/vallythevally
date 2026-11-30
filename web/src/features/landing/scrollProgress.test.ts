import { describe, expect, it } from "vitest";
import { chapterScrollTop, FADE_RATIO, HOLD_RATIO, progressOf, slideOpacity, STEP_COUNT, stepOf } from "./scrollProgress";

describe("progressOf", () => {
  it("고정 구간 600dvh 안의 위치를 0~1로 돌려준다", () => {
    expect(progressOf(0, 0, 5400, 900)).toBe(0);
    expect(progressOf(2250, 0, 5400, 900)).toBeCloseTo(0.5);
    expect(progressOf(4500, 0, 5400, 900)).toBe(1);
  });
  it("구간 밖은 0과 1로 자른다", () => {
    expect(progressOf(-10, 0, 5400, 900)).toBe(0);
    expect(progressOf(6000, 0, 5400, 900)).toBe(1);
  });
  it("구간이 뷰포트보다 짧으면 0이다", () => {
    expect(progressOf(100, 0, 800, 900)).toBe(0);
  });
});

describe("stepOf", () => {
  it("진행률 5등분마다 장 번호가 1에서 5까지 바뀐다", () => {
    expect(STEP_COUNT).toBe(5);
    expect([0, 0.1999, 0.2, 0.3999, 0.4, 0.5999, 0.6, 0.7999, 0.8, 1].map((progress) => stepOf(progress))).toEqual([
      1, 1, 2, 2, 3, 3, 4, 4, 5, 5,
    ]);
  });
  it("범위 밖 진행률을 자르고 임의의 장 수에 맞춰 계산한다", () => {
    expect(stepOf(-0.2)).toBe(1);
    expect(stepOf(1.5)).toBe(5);
    expect([0, 0.33, 0.34, 0.66, 0.67, 1].map((progress) => stepOf(progress, 3))).toEqual([1, 1, 2, 2, 3, 3]);
  });
});

describe("slideOpacity", () => {
  it("첫 장은 58% 유지 후 14% 구간에 걸쳐 사라진다", () => {
    expect(slideOpacity(0, 0)).toBe(1);
    expect(slideOpacity(HOLD_RATIO / 5, 0)).toBeCloseTo(1);
    expect(slideOpacity((HOLD_RATIO + FADE_RATIO / 2) / 5, 0)).toBeCloseTo(0.5);
    expect(slideOpacity((HOLD_RATIO + FADE_RATIO) / 5, 0)).toBeCloseTo(0);
    expect(slideOpacity(0.5, 0)).toBe(0);
  });
  it("중간 장은 14%에 걸쳐 들어오고 58% 유지 후 14%에 걸쳐 나간다", () => {
    expect(slideOpacity((2 - FADE_RATIO) / 5, 2)).toBeCloseTo(0);
    expect(slideOpacity((2 - FADE_RATIO / 2) / 5, 2)).toBeCloseTo(0.5);
    expect(slideOpacity(2 / 5, 2)).toBeCloseTo(1);
    expect(slideOpacity((2 + HOLD_RATIO) / 5, 2)).toBeCloseTo(1);
    expect(slideOpacity((2 + HOLD_RATIO + FADE_RATIO / 2) / 5, 2)).toBeCloseTo(0.5);
    expect(slideOpacity((2 + HOLD_RATIO + FADE_RATIO) / 5, 2)).toBeCloseTo(0);
  });
  it("마지막 장은 14%에 걸쳐 들어온 뒤 끝까지 불투명도 1을 유지한다", () => {
    expect(slideOpacity((4 - FADE_RATIO) / 5, 4)).toBeCloseTo(0);
    expect(slideOpacity((4 - FADE_RATIO / 2) / 5, 4)).toBeCloseTo(0.5);
    expect(slideOpacity(4 / 5, 4)).toBeCloseTo(1);
    expect(slideOpacity(1, 4)).toBe(1);
  });
  it("장 수가 5가 아니어도 같은 비율로 계산한다", () => {
    expect(slideOpacity((1 - FADE_RATIO / 2) / 3, 1, 3)).toBeCloseTo(0.5);
    expect(slideOpacity((1 + HOLD_RATIO) / 3, 1, 3)).toBeCloseTo(1);
    expect(slideOpacity((1 + HOLD_RATIO + FADE_RATIO / 2) / 3, 1, 3)).toBeCloseTo(0.5);
    expect(slideOpacity((5 - FADE_RATIO / 2) / 6, 5, 6)).toBeCloseTo(0.5);
    expect(slideOpacity(1, 5, 6)).toBe(1);
  });
});

describe("chapterScrollTop", () => {
  it("각 장의 목표 스크롤 위치가 해당 장의 완전 표시 구간에 닿는다", () => {
    for (let index = 0; index < STEP_COUNT; index++) {
      const top = chapterScrollTop(index, 72, 5400, 900);
      const progress = progressOf(top, 72, 5400, 900);
      expect(stepOf(progress)).toBe(index + 1);
      expect(slideOpacity(progress, index)).toBe(1);
    }
  });
  it("구간이 뷰포트보다 짧으면 pinTop을 돌려준다", () => {
    expect(chapterScrollTop(2, 72, 800, 900)).toBe(72);
  });
});
