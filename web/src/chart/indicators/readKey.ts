import { effectiveRegularHours, type SeriesKey } from "../../api/bars";
import type { Period } from "../../api/generated/Period";
import { isMinutePeriod, isStockCode, MINUTE_PERIOD_MINUTES, minutePeriodMinutes } from "../../lib/symbol";
import type { ShownVenue } from "../../lib/venue";
import { compareVenue } from "../compare";

export function readKey(code: string, chart: SeriesKey, series: (period: Period) => SeriesKey | null): SeriesKey | null {
  if (isMinutePeriod(code)) {
    const base = minutePeriodMinutes(chart.period);
    const own = MINUTE_PERIOD_MINUTES[code];
    return base !== null && own > base && own % base === 0 ? series(code) : null;
  }
  if (!isStockCode(code)) return null;
  const venue = compareVenue(code, { symbol: chart.symbol, venue: chart.venue as ShownVenue | null });
  return { symbol: code, venue, period: chart.period, ...(effectiveRegularHours(venue, Boolean(chart.regularHours)) ? { regularHours: true } : {}) };
}
