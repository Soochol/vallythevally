export const FLASH = { tick: 420, row: 900, note: 1400 } as const;

export const PULSE_MS = 600;

export const BAR_SLIDE_MS = 120;

export const REPLAY_GUARD_MS = 250;

export const BUSY_WINDOW_PER_SECOND = 8;

export type FlashStrength = "off" | "soft" | "normal";

export const FLASH_STRENGTH_SCALE: Readonly<Record<FlashStrength, number>> = { off: 0, soft: 0.5, normal: 1 };

export function shouldReplay(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= REPLAY_GUARD_MS;
}

export const RATE_WINDOW_MS = 1000;

export function countRecent(receivedAts: Iterable<number>, now: number): number {
  let count = 0;
  for (const at of receivedAts) if (at > 0 && now - at < RATE_WINDOW_MS) count += 1;
  return count;
}

export const MAX_STAGGERED_ROWS = 10;

export function busyScale(eventsPerSecond: number): number {
  return eventsPerSecond > BUSY_WINDOW_PER_SECOND ? 0.5 : 1;
}

export function reducesMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function scrollBehavior(): ScrollBehavior {
  return reducesMotion() ? "auto" : "smooth";
}
