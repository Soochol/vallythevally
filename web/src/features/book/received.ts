import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import { kstDayStartOf } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";

export interface Received<T> {
  readonly data: T;
  readonly receivedAt: UnixSeconds;
}

export const GIVE_UP_CLOCK = clockSec(16, 0);

export async function receiveNow<T>(load: () => Promise<T>): Promise<Received<T>> {
  const receivedAt = serverSecondsNow();
  return { data: await load(), receivedAt };
}

export const receivedFrom = (receivedAt: UnixSeconds, kstDay: number, clock: number): boolean => receivedAt >= kstDayStartOf(kstDay) + clock;

export const receivedAfterGiveUp = (received: Received<unknown> | undefined, kstDay: number): boolean =>
  received !== undefined && receivedFrom(received.receivedAt, kstDay, GIVE_UP_CLOCK);
