import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstDay as kstDayOf } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";
import { krxRegularClose } from "./krxClose";

export const KRX_CLOSE_RETRY_MS = 30_000;

const KRX_CLOSE_ASK_AFTER = clockSec(15, 31);
const KRX_CLOSE_GIVE_UP_AT = clockSec(16, 0);
const KRX_CLOSE_BARS = 1000;

const dayStartOf = (kstDay: number): UnixSeconds => kstDay * DAY_SECONDS - KST_OFFSET_SECONDS;

function isSettled(bars: readonly Bar[] | undefined, kstDay: number): boolean {
  const now = serverSecondsNow();
  return now >= dayStartOf(kstDay) + KRX_CLOSE_GIVE_UP_AT || (bars !== undefined && krxRegularClose(bars, kstDay, now).kind === "final");
}

export const krxCloseBarsQuery = (code: SymbolCode, kstDay: number) => ({
  queryKey: ["krx-close-bars", code, kstDay] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<readonly Bar[]> => {
    const page = await fetchBarsPage({ symbol: code, venue: "krx", period: "1m", limit: KRX_CLOSE_BARS }, signal);
    return page.current === null ? page.bars : [...page.bars, page.current];
  },
  refetchInterval: (query: { state: { data?: readonly Bar[] } }) => (isSettled(query.state.data, kstDay) ? (false as const) : KRX_CLOSE_RETRY_MS),
  staleTime: Infinity,
  retry: false,
});

export function useKrxClose(code: SymbolCode, summaryAt: UnixSeconds | null, now: UnixSeconds, enabled: boolean): number | null {
  const kstDay = summaryAt === null ? null : kstDayOf(summaryAt);
  const askable = kstDay !== null && now >= dayStartOf(kstDay) + KRX_CLOSE_ASK_AFTER;
  const bars = useQuery({ ...krxCloseBarsQuery(code, kstDay ?? 0), enabled: enabled && askable }).data;
  if (kstDay === null || bars === undefined) return null;
  const close = krxRegularClose(bars, kstDay, now);
  return close.kind === "final" ? close.price : null;
}
