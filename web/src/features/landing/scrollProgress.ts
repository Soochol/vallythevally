import { SLIDES } from "./slides";

export const STEP_COUNT = SLIDES.length;
export const HOLD_RATIO = 0.58;
export const FADE_RATIO = 0.14;
export const VISIBLE_OPACITY_THRESHOLD = 0.01;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function progressOf(scrollTop: number, pinTop: number, pinHeight: number, viewportHeight: number): number {
  const range = pinHeight - viewportHeight;
  if (range <= 0) return 0;
  return clamp01((scrollTop - pinTop) / range);
}

export function stepOf(progress: number, stepCount: number = STEP_COUNT): number {
  const clamped = clamp01(progress);
  return Math.min(stepCount, Math.floor(clamped * stepCount) + 1);
}

export function slideOpacity(progress: number, index: number, stepCount: number = STEP_COUNT): number {
  const local = clamp01(progress) * stepCount - index;
  const fadeIn = index === 0 ? 1 : clamp01((local + FADE_RATIO) / FADE_RATIO);
  const fadeOut = index === stepCount - 1 ? 1 : clamp01((HOLD_RATIO + FADE_RATIO - local) / FADE_RATIO);
  return Math.min(fadeIn, fadeOut);
}

export function chapterScrollTop(
  index: number,
  pinTop: number,
  pinHeight: number,
  viewportHeight: number,
  stepCount: number = STEP_COUNT,
): number {
  const range = pinHeight - viewportHeight;
  if (range <= 0) return pinTop;
  const targetProgress = index <= 0 ? 0 : Math.min(1, (index + 0.2) / stepCount);
  return pinTop + targetProgress * range;
}
