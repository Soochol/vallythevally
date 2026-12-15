import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay as kstDayOf } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";
import { type Received, receiveNow, receivedAfterGiveUp, receivedFrom } from "../book/received";
import { krxRegularClose, summaryBehindTradingDay } from "./krxClose";

export const KRX_CLOSE_RETRY_MS = 30_000;

const KRX_CLOSE_ASK_AFTER = clockSec(15, 31);
const KRX_CLOSE_BARS = 1000;

function isSettled(received: Received<readonly Bar[]> | undefined, kstDay: number): boolean {
  return received !== undefined && (receivedAfterGiveUp(received, kstDay) || krxRegularClose(received.data, kstDay, received.receivedAt).kind === "final");
}

export const krxCloseBarsQuery = (code: SymbolCode, kstDay: number) => ({
  queryKey: ["krx-close-bars", code, kstDay] as const,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<Received<readonly Bar[]>> =>
    receiveNow(async () => {
      const page = await fetchBarsPage({ symbol: code, venue: "krx", period: "1m", limit: KRX_CLOSE_BARS }, signal);
      return page.current === null ? page.bars : [...page.bars, page.current];
    }),
  refetchInterval: (query: { state: { data?: Received<readonly Bar[]> } }) => (isSettled(query.state.data, kstDay) ? (false as const) : KRX_CLOSE_RETRY_MS),
  staleTime: (query: { state: { data?: Received<readonly Bar[]> } }) => (isSettled(query.state.data, kstDay) ? Infinity : 0),
  retry: false,
});

export function useKrxClose(code: SymbolCode, summaryAt: UnixSeconds | null, now: UnixSeconds, enabled: boolean): number | null {
  const kstDay = summaryAt === null ? null : kstDayOf(summaryAt);
  const behind = kstDay !== null && summaryBehindTradingDay(kstDay, kstDayOf(now), now);
  const askable = kstDay !== null && !behind && receivedFrom(now, kstDay, KRX_CLOSE_ASK_AFTER);
  const received = useQuery({ ...krxCloseBarsQuery(code, kstDay ?? 0), enabled: enabled && askable }).data;
  if (kstDay === null || behind || received === undefined) return null;
  const close = krxRegularClose(received.data, kstDay, received.receivedAt);
  return close.kind === "pending" ? null : close.price;
}
