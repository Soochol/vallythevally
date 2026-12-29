import type { CSSProperties } from "react";
import { dayText, plainWon, signedWon, toneOf } from "./etfText";
import { type DailyFlowGroup, SUMMED_DAYS } from "./flowGroups";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

export function DailyFlow({ groups, dates }: { groups: readonly DailyFlowGroup[]; dates: readonly string[] }) {
  const { tip, showTip, hideTip } = usePointerTip();
  const largest = Math.max(1, ...groups.flatMap((group) => group.days.map(Math.abs)));
  const summedDays = Math.min(SUMMED_DAYS, dates.length);
  const describe = (won: number) => (won === 0 ? "들고 난 돈 없음" : `${won > 0 ? "들어온 돈" : "나간 돈"} ${plainWon(won)}`);
  return (
    <div className="eb-daily" style={{ "--eb-day-count": dates.length } as CSSProperties}>
      {groups.map((group) => (
        <div key={group.name} className="eb-daily-row" role="group" aria-label={`${group.name}, ${summedDays}일 합계 ${signedWon(group.netWon)}`}>
          <b>{group.name}</b>
          <div className="eb-daily-days">
            {group.days.map((won, index) => {
              const date = dates[index]!;
              return (
                <span
                  key={date}
                  role="img"
                  aria-label={`${dayText(date)} ${describe(won)}`}
                  data-side={won < 0 ? "out" : "in"}
                  onPointerMove={(event) => showTip(event, `${group.name}/${date}`, () => <><TipTitle>{group.name}</TipTitle><TipRow name={dayText(date)}>{describe(won)}</TipRow></>)}
                  onPointerLeave={hideTip}
                >
                  {won !== 0 && <i style={{ height: `${Math.sqrt(Math.abs(won) / largest) * 50}%` }} />}
                </span>
              );
            })}
          </div>
          <b className="eb-row-value" data-tone={toneOf(group.netWon)}>{signedWon(group.netWon)}</b>
        </div>
      ))}
      <div className="eb-daily-row" data-foot="true" aria-hidden="true">
        <span />
        <div className="eb-daily-days">{dates.map((date) => <span key={date}>{dayText(date)}</span>)}</div>
        <span>{summedDays}일 합계</span>
      </div>
      {tip}
    </div>
  );
}
