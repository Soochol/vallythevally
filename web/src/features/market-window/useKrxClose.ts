import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverSecondsNow } from "../../api/outage/upstreamOutage";
import { askUntilSettled, receivedAfterGiveUp, receivedFrom, type Received } from "../../api/received";
import { useServerCalendarStore } from "../../api/serverMode";
import { fetchKrxClose } from "../../api/userData";
import { kstDay as kstDayOf } from "../../lib/kst";
import { DEFAULT_TRADING_HOURS, sessionSchedule, type TradingHours, tradingHoursForDay, tradingHoursForTime } from "../../lib/marketSession";
import { isDailyCloseSettled, isKrxCloseAskWindow, krxCloseWindowDay, krxDailyClose, krxRegularClose, summaryBehindTradingDay } from "./krxClose";

const KRX_CLOSE_BARS = 1000;
const DAILY_UNSETTLED_STALE_MS = 30_000;

async function fetchKrxMinuteBars(code: SymbolCode, signal: AbortSignal): Promise<readonly Bar[]> {
  const page = await fetchBarsPage({ symbol: code, venue: "krx", period: "1m", limit: KRX_CLOSE_BARS }, signal);
  return page.current === null ? page.bars : [...page.bars, page.current];
}

export const krxCloseDailyQuery = (
  code: SymbolCode,
  windowDay: number,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
) => ({
  queryKey: ["krx-close", code, windowDay, hours.closeMinute] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Received<SymbolKrxClose>> => {
    const receivedAt = serverSecondsNow();
    return { data: await fetchKrxClose(code, signal), receivedAt };
  },
  staleTime: (query: { readonly state: { readonly data?: Received<SymbolKrxClose> } }) => {
    const received = query.state.data;
    if (received === undefined) return DAILY_UNSETTLED_STALE_MS;
    if (isDailyCloseSettled(received, windowDay, hours)) return Infinity;
    if (!receivedFrom(received.receivedAt, windowDay, sessionSchedule(hours).closeMinuteEnd)) return 0;
    return DAILY_UNSETTLED_STALE_MS;
  },
});

export const krxCloseBarsQuery = (
  code: SymbolCode,
  kstDay: number,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
) => ({
  queryKey: ["krx-close-bars", code, kstDay, hours.openMinute, hours.closeMinute] as const,
  ...askUntilSettled(
    (signal) => fetchKrxMinuteBars(code, signal),
    (received) =>
      receivedAfterGiveUp(received, kstDay, hours) ||
      krxRegularClose(received.data, kstDay, received.receivedAt, hours).kind === "final",
  ),
});

export function useKrxClose(code: SymbolCode, summaryAt: UnixSeconds | null, now: UnixSeconds, enabled: boolean): number | null {
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const summaryDay = summaryAt === null ? null : kstDayOf(summaryAt);
  const behind = summaryDay !== null && summaryBehindTradingDay(summaryDay, kstDayOf(now), now);
  const activeSummaryDay = summaryDay !== null && !behind ? summaryDay : null;
  const nowHours = tradingHoursForTime(now, tradingHours);
  const windowDay = krxCloseWindowDay(now);
  const windowHours = tradingHoursForDay(windowDay, tradingHours);
  const summaryHours = activeSummaryDay === null ? DEFAULT_TRADING_HOURS : tradingHoursForDay(activeSummaryDay, tradingHours);
  const closeMinuteEnd = sessionSchedule(summaryHours).closeMinuteEnd;
  const dailyQuery = useQuery({
    ...krxCloseDailyQuery(code, windowDay, windowHours),
    enabled: enabled && isKrxCloseAskWindow(now, nowHours) && !behind,
  });
  const dailyFinal = activeSummaryDay !== null && dailyQuery.data !== undefined
    ? krxDailyClose(dailyQuery.data.data, activeSummaryDay, dailyQuery.data.receivedAt, summaryHours)
    : null;
  const dailyReadyForClose =
    activeSummaryDay !== null &&
    dailyQuery.data !== undefined &&
    receivedFrom(dailyQuery.data.receivedAt, activeSummaryDay, closeMinuteEnd);
  const needsBarFallback =
    activeSummaryDay !== null &&
    receivedFrom(now, activeSummaryDay, closeMinuteEnd) &&
    (dailyQuery.isError || (dailyReadyForClose && dailyFinal === null));
  const barsReceived = useQuery({
    ...krxCloseBarsQuery(code, activeSummaryDay ?? 0, summaryHours),
    enabled: enabled && needsBarFallback,
  }).data;
  if (activeSummaryDay === null) return null;
  if (dailyFinal !== null) return dailyFinal;
  if (!needsBarFallback || barsReceived === undefined) return null;
  const close = krxRegularClose(barsReceived.data, activeSummaryDay, barsReceived.receivedAt, summaryHours);
  return close.kind === "pending" ? null : close.price;
}
