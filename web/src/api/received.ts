import type { UnixSeconds } from "./generated/UnixSeconds";
import { serverSecondsNow } from "./outage/upstreamOutage";
import { kstDayStartOf } from "../lib/kst";
import { CLOSE_RETRY_END_SECOND } from "../lib/marketSession";

export interface Received<T> {
  readonly data: T;
  readonly receivedAt: UnixSeconds;
}

interface ReceivedQuery<T> {
  readonly state: { readonly data?: Received<T> };
}

const RETRY_MS = 30_000;

export const receivedFrom = (receivedAt: UnixSeconds, kstDay: number, clock: number): boolean => receivedAt >= kstDayStartOf(kstDay) + clock;

export const receivedAfterGiveUp = (received: Received<unknown>, kstDay: number): boolean => receivedFrom(received.receivedAt, kstDay, CLOSE_RETRY_END_SECOND);

export function askUntilSettled<T>(load: (signal: AbortSignal) => Promise<T>, isSettled: (received: Received<T>) => boolean) {
  const settled = ({ state }: ReceivedQuery<T>): boolean => state.data !== undefined && isSettled(state.data);
  return {
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Received<T>> => {
      const receivedAt = serverSecondsNow();
      return { data: await load(signal), receivedAt };
    },
    refetchInterval: (query: ReceivedQuery<T>) => (settled(query) ? (false as const) : RETRY_MS),
    staleTime: (query: ReceivedQuery<T>) => (settled(query) ? Infinity : 0),
    retry: false,
  };
}
