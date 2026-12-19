import { describe, expect, it } from "vitest";
import {
  chapterScrollTop,
  FADE_RATIO,
  formatReplayClockMs,
  HOLD_RATIO,
  progressOf,
  REPLAY_CLOCK_BASE_MS,
  REPLAY_CLOCK_SPAN_MS,
  REPLAY_SCENE_INDEX,
  replayClockAtProgress,
  replayHoldProgress,
  slideOpacity,
  STEP_COUNT,
  stepOf,
} from "./scrollProgress";

describe("progressOf", () => {
  it("고정 구간 1020dvh 안의 위치를 0~1로 돌려준다", () => {
    expect(progressOf(0, 0, 9180, 900)).toBe(0);
    expect(progressOf(4140, 0, 9180, 900)).toBeCloseTo(0.5);
    expect(progressOf(8280, 0, 9180, 900)).toBe(1);
  });
  it("구간 밖은 0과 1로 자른다", () => {
    expect(progressOf(-10, 0, 9180, 900)).toBe(0);
    expect(progressOf(10000, 0, 9180, 900)).toBe(1);
  });
  it("구간이 뷰포트보다 짧으면 0이다", () => {
    expect(progressOf(100, 0, 800, 900)).toBe(0);
  });
});

describe("stepOf", () => {
  it("진행률 8등분마다 장 번호가 1에서 8까지 바뀐다", () => {
    expect(STEP_COUNT).toBe(8);
    expect(
      [0, 0.124, 0.125, 0.249, 0.25, 0.374, 0.375, 0.499, 0.5, 0.624, 0.625, 0.749, 0.75, 0.874, 0.875, 1].map((progress) =>
        stepOf(progress),
      ),
    ).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
  });
  it("범위 밖 진행률을 자르고 임의의 장 수에 맞춰 계산한다", () => {
    expect(stepOf(-0.2)).toBe(1);
    expect(stepOf(1.5)).toBe(8);
    expect([0, 0.33, 0.34, 0.66, 0.67, 1].map((progress) => stepOf(progress, 3))).toEqual([1, 1, 2, 2, 3, 3]);
  });
});

describe("slideOpacity", () => {
  it("첫 장은 58% 유지 후 14% 구간에 걸쳐 사라진다", () => {
    expect(slideOpacity(0, 0)).toBe(1);
    expect(slideOpacity(HOLD_RATIO / STEP_COUNT, 0)).toBeCloseTo(1);
    expect(slideOpacity((HOLD_RATIO + FADE_RATIO / 2) / STEP_COUNT, 0)).toBeCloseTo(0.5);
    expect(slideOpacity((HOLD_RATIO + FADE_RATIO) / STEP_COUNT, 0)).toBeCloseTo(0);
    expect(slideOpacity(0.5, 0)).toBe(0);
  });
  it("중간 장은 14%에 걸쳐 들어오고 58% 유지 후 14%에 걸쳐 나간다", () => {
    expect(slideOpacity((2 - FADE_RATIO) / STEP_COUNT, 2)).toBeCloseTo(0);
    expect(slideOpacity((2 - FADE_RATIO / 2) / STEP_COUNT, 2)).toBeCloseTo(0.5);
    expect(slideOpacity(2 / STEP_COUNT, 2)).toBeCloseTo(1);
    expect(slideOpacity((2 + HOLD_RATIO) / STEP_COUNT, 2)).toBeCloseTo(1);
    expect(slideOpacity((2 + HOLD_RATIO + FADE_RATIO / 2) / STEP_COUNT, 2)).toBeCloseTo(0.5);
    expect(slideOpacity((2 + HOLD_RATIO + FADE_RATIO) / STEP_COUNT, 2)).toBeCloseTo(0);
  });
  it("마지막 장은 14%에 걸쳐 들어온 뒤 끝까지 불투명도 1을 유지한다", () => {
    const last = STEP_COUNT - 1;
    expect(slideOpacity((last - FADE_RATIO) / STEP_COUNT, last)).toBeCloseTo(0);
    expect(slideOpacity((last - FADE_RATIO / 2) / STEP_COUNT, last)).toBeCloseTo(0.5);
    expect(slideOpacity(last / STEP_COUNT, last)).toBeCloseTo(1);
    expect(slideOpacity(1, last)).toBe(1);
  });
  it("장 수가 8이 아니어도 같은 비율로 계산한다", () => {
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
      const top = chapterScrollTop(index, 72, 9180, 900);
      const progress = progressOf(top, 72, 9180, 900);
      expect(stepOf(progress)).toBe(index + 1);
      expect(slideOpacity(progress, index)).toBe(1);
    }
  });
  it("구간이 뷰포트보다 짧으면 pinTop을 돌려준다", () => {
    expect(chapterScrollTop(2, 72, 800, 900)).toBe(72);
  });
});

describe("replayHoldProgress and replayClockAtProgress", () => {
  it("같은 진행률은 같은 시각을 돌려주고 3장 유지 구간에서 내리면 증가·올리면 감소한다", () => {
    const startP = REPLAY_SCENE_INDEX / STEP_COUNT;
    const midP = (REPLAY_SCENE_INDEX + HOLD_RATIO * 0.5) / STEP_COUNT;
    const endP = (REPLAY_SCENE_INDEX + HOLD_RATIO) / STEP_COUNT;

    expect(replayHoldProgress(startP)).toBeCloseTo(0);
    expect(replayHoldProgress(midP)).toBeCloseTo(0.5);
    expect(replayHoldProgress(endP)).toBeCloseTo(1);

    const startClock = replayClockAtProgress(startP);
    const midClock = replayClockAtProgress(midP);
    const endClock = replayClockAtProgress(endP);

    expect(startClock).toBe("10:24:07.316");
    expect(midClock).toBe("10:24:52.316");
    expect(endClock).toBe("10:25:37.316");
    expect(replayClockAtProgress(midP)).toBe(midClock);
    expect(startClock < midClock).toBe(true);
    expect(midClock < endClock).toBe(true);
    expect(endClock > midClock).toBe(true);
    expect(midClock > startClock).toBe(true);
  });

  it("3장 유지 구간 밖에서는 0과 1로 자르고 음수·비유한·24시간 넘김을 정규화한다", () => {
    expect(replayHoldProgress(0)).toBe(0);
    expect(replayHoldProgress((REPLAY_SCENE_INDEX - 0.1) / STEP_COUNT)).toBe(0);
    expect(replayHoldProgress((REPLAY_SCENE_INDEX + HOLD_RATIO + 0.2) / STEP_COUNT)).toBe(1);
    expect(replayHoldProgress(1)).toBe(1);
    expect(replayClockAtProgress(0)).toBe(formatReplayClockMs(REPLAY_CLOCK_BASE_MS));
    expect(replayClockAtProgress(1)).toBe(formatReplayClockMs(REPLAY_CLOCK_BASE_MS + REPLAY_CLOCK_SPAN_MS));
    expect(replayClockAtProgress(Number.NaN)).toBe("10:24:07.316");
    expect(formatReplayClockMs(-500)).toBe("00:00:00.000");
    expect(formatReplayClockMs(Number.POSITIVE_INFINITY)).toBe("00:00:00.000");
    expect(formatReplayClockMs(REPLAY_CLOCK_BASE_MS + 14 * 3600000)).toBe("00:24:07.316");
    expect(formatReplayClockMs(REPLAY_CLOCK_BASE_MS + 24 * 3600000)).toBe("10:24:07.316");
  });
});
