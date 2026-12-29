import type { Bar } from "../api/generated/Bar";

export function withVolume({ a, ...bar }: Bar, v: number): Bar {
  if (a === undefined || (bar.v === 0 && v > 0)) return { ...bar, v };
  return { ...bar, v, a: v === bar.v ? a : Math.round((a / bar.v) * v) };
}

export function withHeldTraded(held: Bar | undefined, next: Bar): Bar {
  if (next.a !== undefined || held?.a === undefined) return next;
  return withVolume({ ...next, v: held.v, a: held.a }, next.v);
}
