import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import { askUntilSettled, receivedAfterGiveUp, receivedFrom, type Received } from "../../api/received";
import { fetchKrxClose } from "../../api/userData";
import { kstDay as kstDayOf } from "../../lib/kst";
import { CLOSE_MINUTE_END_SECOND } from "../../lib/marketSession";
import { isDailyCloseSettled, isKrxCloseAskWindow, krxCloseWindowDay, krxDailyClose, krxRegularClose, summaryBehindTradingDay } from "./krxClose";

const KRX_CLOSE_BARS = 1000;
const DAILY_UNSETTLED_STALE_MS = 30_000;

async function fetchKrxMinuteBars(code: SymbolCode, signal: AbortSignal): Promise<readonly Bar[]> {
  const page = await fetchBarsPage({ symbol: code, venue: "krx", period: "1m", limit: KRX_CLOSE_BARS }, signal);
  return page.current === null ? page.bars : [...page.bars, page.current];
}

export const krxCloseDailyQuery = (code: SymbolCode, windowDay: number) => ({
  queryKey: ["krx-close", code, windowDay] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Received<SymbolKrxClose>> => {
    const receivedAt = serverSecondsNow();
    return { data: await fetchKrxClose(code, signal), receivedAt };
  },
  staleTime: (query: { readonly state: { readonly data?: Received<SymbolKrxClose> } }) =>
    query.state.data !== undefined && isDailyCloseSettled(query.state.data, windowDay) ? Infinity : DAILY_UNSETTLED_STALE_MS,
  retry: false,
});

export const krxCloseBarsQuery = (code: SymbolCode, kstDay: number) => ({
  queryKey: ["krx-close-bars", code, kstDay] as const,
  ...askUntilSettled(
    (signal) => fetchKrxMinuteBars(code, signal),
    (received) => receivedAfterGiveUp(received, kstDay) || krxRegularClose(received.data, kstDay, received.receivedAt).kind === "final",
  ),
});

export function useKrxClose(code: SymbolCode, summaryAt: UnixSeconds | null, now: UnixSeconds, enabled: boolean): number | null {
  const summaryDay = summaryAt === null ? null : kstDayOf(summaryAt);
  const behind = summaryDay !== null && summaryBehindTradingDay(summaryDay, kstDayOf(now), now);
  const activeSummaryDay = summaryDay !== null && !behind ? summaryDay : null;
  const dailyQuery = useQuery({ ...krxCloseDailyQuery(code, krxCloseWindowDay(now)), enabled: enabled && isKrxCloseAskWindow(now) && !behind });
  const dailyFinal = activeSummaryDay !== null && dailyQuery.data !== undefined
    ? krxDailyClose(dailyQuery.data.data, activeSummaryDay, dailyQuery.data.receivedAt)
    : null;
  const needsBarFallback =
    activeSummaryDay !== null &&
    receivedFrom(now, activeSummaryDay, CLOSE_MINUTE_END_SECOND) &&
    (dailyQuery.isError || (dailyQuery.data !== undefined && dailyFinal === null));
  const barsReceived = useQuery({ ...krxCloseBarsQuery(code, activeSummaryDay ?? 0), enabled: enabled && needsBarFallback }).data;
  if (activeSummaryDay === null) return null;
  if (dailyFinal !== null) return dailyFinal;
  if (!needsBarFallback || barsReceived === undefined) return null;
  const close = krxRegularClose(barsReceived.data, activeSummaryDay, barsReceived.receivedAt);
  return close.kind === "pending" ? null : close.price;
}
