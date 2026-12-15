import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import { askUntilSettled, receivedAfterGiveUp, receivedFrom } from "../../api/received";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay as kstDayOf } from "../../lib/kst";
import { CLOSE_MINUTE_END_SECOND } from "../../lib/marketSession";
import { krxRegularClose, summaryBehindTradingDay } from "./krxClose";

const KRX_CLOSE_BARS = 1000;

async function fetchKrxMinuteBars(code: SymbolCode, signal: AbortSignal): Promise<readonly Bar[]> {
  const page = await fetchBarsPage({ symbol: code, venue: "krx", period: "1m", limit: KRX_CLOSE_BARS }, signal);
  return page.current === null ? page.bars : [...page.bars, page.current];
}

export const krxCloseBarsQuery = (code: SymbolCode, kstDay: number) => ({
  queryKey: ["krx-close-bars", code, kstDay] as const,
  ...askUntilSettled(
    (signal) => fetchKrxMinuteBars(code, signal),
    (received) => receivedAfterGiveUp(received, kstDay) || krxRegularClose(received.data, kstDay, received.receivedAt).kind === "final",
  ),
});

export function useKrxClose(code: SymbolCode, summaryAt: UnixSeconds | null, now: UnixSeconds, enabled: boolean): number | null {
  const kstDay = summaryAt === null ? null : kstDayOf(summaryAt);
  const behind = kstDay !== null && summaryBehindTradingDay(kstDay, kstDayOf(now), now);
  const askable = kstDay !== null && !behind && receivedFrom(now, kstDay, CLOSE_MINUTE_END_SECOND);
  const received = useQuery({ ...krxCloseBarsQuery(code, kstDay ?? 0), enabled: enabled && askable }).data;
  if (kstDay === null || behind || received === undefined) return null;
  const close = krxRegularClose(received.data, kstDay, received.receivedAt);
  return close.kind === "pending" ? null : close.price;
}
