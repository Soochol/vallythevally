import { useMemo } from "react";
import { useEtfLeverage } from "../../../api/etf";
import { useServerMinute } from "../../../api/serverClock";
import { useServerCalendarStore } from "../../../api/serverMode";
import { kstDayStart } from "../../../lib/kst";
import { tradingHoursForTime } from "../../../lib/marketSession";
import { useServerMarketClosed } from "../../../stores/marketClosed";
import { leverageHeadline, leverageOrder } from "./leverageOrders";
import { useDayRates } from "./useDayRates";

const SHOWN_MINUTES = 60;

function useLastHour(): boolean {
  const now = useServerMinute();
  const closed = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const minute = Math.floor((now - kstDayStart(now)) / 60);
  const { closeMinute } = tradingHoursForTime(now, tradingHours);
  return closed !== true && minute >= closeMinute - SHOWN_MINUTES && minute < closeMinute;
}

function LeverageOrders() {
  const leverage = useEtfLeverage();
  const rows = useMemo(() => (leverage.data?.rows ?? []).filter((row) => row.exposures.length > 0), [leverage.data]);
  const live = useDayRates(useMemo(() => rows.map((row) => row.rateCode), [rows]));
  if (live.dayName !== "오늘" || live.day === null) return null;
  const headline = leverageHeadline(rows.flatMap((row) => {
    const rate = live.rates.get(row.rateCode);
    const order = rate === undefined ? null : leverageOrder(row, rate, live.day);
    return order === null ? [] : [order];
  }));
  return headline === null ? null : <p className="eb-closing" role="note"><b>레버리지 ETF 마감 주문 어림</b> {headline}</p>;
}

export const ClosingOrders = () => (useLastHour() ? <LeverageOrders /> : null);
