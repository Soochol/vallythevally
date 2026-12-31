import { memo } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { formatWonShort } from "../../lib/won";

const HALF_PCT = 50;
const LEAST_PCT = 4;

function dayText(day: KstDate): string {
  const [, month, date] = day.split("-").map(Number);
  return `${month}월 ${date}일`;
}

export const WhaleDayBars = memo(function WhaleDayBars({ days, earlierNetWon, todayWon }: {
  readonly days: readonly KstDate[];
  readonly earlierNetWon: readonly number[] | undefined;
  readonly todayWon: number;
}) {
  const bars = [...days.map((day, at) => ({ key: day, name: dayText(day), won: earlierNetWon?.[at] ?? 0 })), { key: "today", name: "오늘", won: todayWon }];
  const most = Math.max(1, ...bars.map((bar) => Math.abs(bar.won)));
  return (
    <span className="wh-days" data-testid="whale-days" aria-hidden="true">
      {bars.map(({ key, name, won }) => {
        const height = Math.max(LEAST_PCT, Math.sqrt(Math.abs(won) / most) * HALF_PCT);
        return (
          <span key={key} title={`${name} ${formatWonShort(won, true)}`} data-hover-tooltip="">
            <i data-tone={won > 0 ? "up" : won < 0 ? "down" : undefined} style={{ height: `${height}%`, top: `${won >= 0 ? HALF_PCT - height : HALF_PCT}%` }} />
          </span>
        );
      })}
    </span>
  );
});
