import { afterEach, describe, expect, it, vi } from "vitest";
import { busyScale, countRecent, FLASH, FLASH_STRENGTH_SCALE, reducesMotion, REPLAY_GUARD_MS, shouldReplay } from "./motion";

afterEach(() => vi.unstubAllGlobals());

describe("shouldReplay", () => {
  it("처음 바뀐 칸은 재생한다", () => {
    expect(shouldReplay(null, 1000)).toBe(true);
  });

  it("250ms 안에 다시 바뀌면 재생하지 않는다", () => {
    expect(shouldReplay(1000, 1000)).toBe(false);
    expect(shouldReplay(1000, 1000 + REPLAY_GUARD_MS - 1)).toBe(false);
  });

  it("정확히 250ms가 지나면 다시 재생한다", () => {
    expect(shouldReplay(1000, 1000 + REPLAY_GUARD_MS)).toBe(true);
  });
});

describe("busyScale", () => {
  it("초당 8회까지는 그대로, 넘으면 절반이다", () => {
    expect(busyScale(8)).toBe(1);
    expect(busyScale(9)).toBe(0.5);
  });
});

describe("countRecent", () => {
  it("1초 안에 받은 것만 센다. 0(과거 자료)은 센 적이 없다", () => {
    expect(countRecent([0, 5000, 4500, 4001, 3999, 3000], 5000)).toBe(3);
  });
});

describe("깜빡임 값", () => {
  it("틱 < 강조 < 알림 순서로 길어진다", () => {
    expect(FLASH.tick).toBeLessThan(FLASH.row);
    expect(FLASH.row).toBeLessThan(FLASH.note);
  });

  it("강도 배율은 끔 0, 약 0.5, 보통 1이다", () => {
    expect(FLASH_STRENGTH_SCALE).toEqual({ off: 0, soft: 0.5, normal: 1 });
  });
});

describe("reducesMotion", () => {
  it("matchMedia가 없으면 false다", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(reducesMotion()).toBe(false);
  });

  it("움직임 줄이기 질의 결과를 따른다", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    expect(reducesMotion()).toBe(true);
  });
});
