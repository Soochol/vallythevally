import { useQuery } from "@tanstack/react-query";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { fetchTapeVelocity } from "../../api/microSeries";
import type { StrengthPoint } from "../../feed/strengthTrend";
import { secondOfDay } from "../../feed/tradeTape";
import { kstDateOf, kstDayBounds } from "../brokers/history";

const DAY_STRENGTH_STALE_MS = 60_000;
const LAST_SECOND_OF_MINUTE = 59;
const NO_STRENGTHS: readonly StrengthPoint[] = [];

const minuteCloseStrengths = (page: TapeVelocityPage): readonly StrengthPoint[] =>
  page.points.flatMap((point) => (point.strength === undefined ? [] : [{ second: secondOfDay(point.t) + LAST_SECOND_OF_MINUTE, value: point.strength }]));

export function useDayStrength(code: SymbolCode, tradedAt: UnixSeconds | null, enabled: boolean): readonly StrengthPoint[] {
  const date = tradedAt === null ? null : kstDateOf(tradedAt * 1000);
  const query = useQuery({
    queryKey: ["trades-day-strength", code, date],
    queryFn: ({ signal }) => {
      const { start, end } = kstDayBounds(date!);
      return fetchTapeVelocity(code, "1m", { from: start, to: end - 1 }, signal);
    },
    select: minuteCloseStrengths,
    enabled: enabled && date !== null,
    staleTime: DAY_STRENGTH_STALE_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return query.data ?? NO_STRENGTHS;
}
