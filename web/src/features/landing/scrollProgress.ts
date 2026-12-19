import { SLIDES } from "./slides";

export const STEP_COUNT = SLIDES.length;
export const HOLD_RATIO = 0.58;
export const FADE_RATIO = 0.14;
export const VISIBLE_OPACITY_THRESHOLD = 0.01;
export const REPLAY_SCENE_INDEX = 2;
export const REPLAY_CLOCK_BASE_MS = 37447316;
export const REPLAY_CLOCK_SPAN_MS = 90000;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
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

export function replayHoldProgress(progress: number, stepCount: number = STEP_COUNT): number {
  return clamp01((clamp01(progress) * stepCount - REPLAY_SCENE_INDEX) / HOLD_RATIO);
}

export function formatReplayClockMs(totalMs: number): string {
  const safeMs = Number.isFinite(totalMs) && totalMs >= 0 ? Math.floor(totalMs) : 0;
  const hours = Math.floor(safeMs / 3600000) % 24;
  const minutes = Math.floor(safeMs / 60000) % 60;
  const seconds = Math.floor(safeMs / 1000) % 60;
  const millis = safeMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function replayClockAtProgress(progress: number, stepCount: number = STEP_COUNT): string {
  return formatReplayClockMs(REPLAY_CLOCK_BASE_MS + replayHoldProgress(progress, stepCount) * REPLAY_CLOCK_SPAN_MS);
}
