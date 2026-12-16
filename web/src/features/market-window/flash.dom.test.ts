// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BAR_SLIDE_MS, FLASH, REPLAY_GUARD_MS } from "../../lib/motion";
import { markRapidSlide, replayChangeFade } from "./flash";

let element: HTMLElement;
let fades: { finish: () => void; cancelled: boolean }[];

beforeEach(() => {
  vi.useFakeTimers();
  fades = [];
  element = document.createElement("span");
  element.animate = () => {
    const animation = { onfinish: null as (() => void) | null, cancel: () => { fade.cancelled = true; } };
    const fade = { finish: () => animation.onfinish?.(), cancelled: false };
    fades.push(fade);
    return animation as unknown as Animation;
  };
  document.body.append(element);
});

afterEach(() => {
  element.remove();
  vi.useRealTimers();
});

test("증감 글자는 그대로 보이다가 마지막 구간에서만 흐려지고 끝나면 숨는다", () => {
  replayChangeFade(element);
  vi.advanceTimersByTime(Math.round(FLASH.note * 0.7) - 1);
  expect(fades).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(fades).toHaveLength(1);
  fades[0]!.finish();
  expect(element.style.opacity).toBe("0");
});

test("값이 계속 바뀌는 동안 증감 글자는 흐려지지 않고, 흐려지던 중에 바뀌면 다시 보인다", () => {
  for (let elapsed = 0; elapsed < FLASH.note * 2; elapsed += REPLAY_GUARD_MS) {
    replayChangeFade(element);
    vi.advanceTimersByTime(REPLAY_GUARD_MS);
  }
  expect(fades).toHaveLength(0);
  vi.advanceTimersByTime(FLASH.note);
  expect(fades).toHaveLength(1);
  replayChangeFade(element);
  expect(fades[0]!.cancelled).toBe(true);
  expect(element.style.opacity).toBe("");
});

test("잔량 막대는 미끄러지는 시간보다 빨리 또 바뀔 때만 바로 옮긴다", () => {
  markRapidSlide(element);
  expect(element.hasAttribute("data-rapid")).toBe(false);
  vi.advanceTimersByTime(BAR_SLIDE_MS - 1);
  markRapidSlide(element);
  expect(element.hasAttribute("data-rapid")).toBe(true);
  vi.advanceTimersByTime(BAR_SLIDE_MS);
  markRapidSlide(element);
  expect(element.hasAttribute("data-rapid")).toBe(false);
});
