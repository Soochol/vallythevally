import { TickMarkType, type UTCTimestamp } from "lightweight-charts";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { kstDay } from "./kst";
import { DEFAULT_TRADING_HOURS, secondOfKstDay, sessionSchedule, type TradingHours } from "./marketSession";

// 계약의 t는 진짜 Unix 초다. Lightweight Charts는 UTC로 표시하므로 KST 벽시계로 보이게 9시간을 더한다.
// 이 변환은 이 파일에만 둔다(frontend.md §5.4).
const KST_OFFSET = 32400;

export function toChartTime(t: UnixSeconds): UTCTimestamp {
  return (t + KST_OFFSET) as UTCTimestamp;
}

export function fromChartTime(time: UTCTimestamp): UnixSeconds {
  return time - KST_OFFSET;
}

const pad = (n: number) => String(n).padStart(2, "0");

function kstParts(t: UnixSeconds) {
  const d = new Date((t + KST_OFFSET) * 1000);
  const year = String(d.getUTCFullYear());
  const month = `${year}-${pad(d.getUTCMonth() + 1)}`;
  const day = `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return { year, month, day, date: `${year}-${day}`, clock: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, second: pad(d.getUTCSeconds()) };
}

/** 평일 08:00~20:00(KST). 공휴일은 모른다(frontend.md §2.2). */
export function isMarketOpen(t: UnixSeconds): boolean {
  const d = new Date((t + KST_OFFSET) * 1000);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  return day >= 1 && day <= 5 && hour >= 8 && hour < 20;
}

export function isIntraday(period: Period): boolean {
  return period !== "D" && period !== "W" && period !== "M" && period !== "Q" && period !== "Y";
}

export { kstDay };

export function isRegularHours(t: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const tod = secondOfKstDay(t);
  const schedule = sessionSchedule(hours);
  return tod >= schedule.regularOpen && tod <= schedule.regularClose;
}

export function isRegularHoursBar(t: UnixSeconds, periodMinutes: number, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const tod = secondOfKstDay(t);
  const schedule = sessionSchedule(hours);
  return tod <= schedule.regularClose && tod + periodMinutes * 60 > schedule.regularOpen;
}

export function isRegularTradeTime(t: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const tod = secondOfKstDay(t);
  const schedule = sessionSchedule(hours);
  return tod >= schedule.regularOpen && tod < schedule.closeMinuteEnd;
}

export function kstDateChanges(bars: readonly { t: UnixSeconds }[]): number[] {
  const starts: number[] = [];
  for (let i = 1; i < bars.length; i++) if (kstDay(bars[i]!.t) !== kstDay(bars[i - 1]!.t)) starts.push(i);
  return starts;
}

/** 봉 시각. 일·주·월봉은 날짜만, 분봉은 `2026-11-06 19:55`. */
export function formatBarTime(t: UnixSeconds, period: Period): string {
  return isIntraday(period) ? formatKstMinute(t) : kstParts(t).date;
}

export function formatKstMinute(t: UnixSeconds): string {
  const { date, clock } = kstParts(t);
  return `${date} ${clock}`;
}

/** 한국 시각 `HH:MM`. */
export function formatKstClock(t: UnixSeconds): string {
  return kstParts(t).clock;
}

export function formatKstClockSeconds(t: UnixSeconds): string {
  const { clock, second } = kstParts(t);
  return `${clock}:${second}`;
}

const KST_DAY_WITH_WEEKDAY = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short" });

export const formatKstDayWithWeekday = (t: UnixSeconds): string => KST_DAY_WITH_WEEKDAY.format(new Date(t * 1000));

/**
 * 분봉 시간축 눈금: 하루 안은 `HH:mm`, 날짜가 바뀌는 눈금은 `11-06`, 달·해가 바뀌면 `2026-11`, `2026`.
 * 일·주·월봉은 null을 돌려 라이브러리 기본 눈금을 쓴다. 눈금 값은 차트 시각(KST 벽시계)이다.
 */
export function formatTickMark(time: UTCTimestamp, type: TickMarkType, period: Period): string | null {
  if (!isIntraday(period)) return null;
  const p = kstParts(fromChartTime(time));
  switch (type) {
    case TickMarkType.Year:
      return p.year;
    case TickMarkType.Month:
      return p.month;
    case TickMarkType.DayOfMonth:
      return p.day;
    case TickMarkType.Time:
    case TickMarkType.TimeWithSeconds:
      return p.clock;
  }
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

export function kstDateOf(t: UnixSeconds): string {
  const date = new Date(toChartTime(t) * 1000);
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}
