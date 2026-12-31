import { useContext, useMemo } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { direction } from "../../lib/format";
import { WatchDayContext } from "../watch/dayContext";
import { type DayPoint, dayPoints, rowRise, strokePath } from "../watch/dayLine";
import { RankingFlowContext } from "./rankingContext";
import { strongShare } from "./rankingFlow";

const SHARE_SLACK = 1e-6;

interface RankDay {
  readonly before: readonly DayPoint[];
  readonly since: readonly DayPoint[];
  readonly rate: number;
}

function useRankDay({ code, changeRate }: RankingRow): RankDay | null {
  const day = useContext(WatchDayContext);
  const flow = useContext(RankingFlowContext);
  return useMemo(() => {
    const line = day.lines.get(code);
    const points = line === undefined ? [] : dayPoints(line, day, changeRate);
    const last = points.at(-1);
    if (last === undefined) return null;
    const from = strongShare(flow, code, day);
    const since = points.filter(({ x }) => x >= from - SHARE_SLACK);
    return { before: points.slice(0, points.length - since.length + 1), since, rate: last.rate };
  }, [day, flow, code, changeRate]);
}

const heightOf = (rate: number) => `${50 - rowRise(rate) * 46}%`;

export function RankDayLine({ row }: { readonly row: RankingRow }) {
  const day = useRankDay(row);
  return (
    <span className="rk-day" data-day-line="" aria-hidden="true">
      {day !== null && (
        <>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" data-tone={direction(day.rate)}>
            <path className="rk-day-base" d="M0 50H100" />
            {day.before.length > 1 && <path className="rk-day-before" d={strokePath(day.before, rowRise)} />}
            {day.since.length > 1 && <path className="rk-day-since" d={strokePath(day.since, rowRise)} />}
          </svg>
          <i className="rk-day-dot" data-tone={direction(day.rate)} style={{ top: heightOf(day.rate) }} />
        </>
      )}
    </span>
  );
}

export function RankDayBackdrop({ row }: { readonly row: RankingRow }) {
  const day = useRankDay(row);
  if (day === null) return null;
  return (
    <svg className="rk-day-backdrop" data-day-backdrop="" viewBox="0 0 100 100" preserveAspectRatio="none" data-tone={direction(day.rate)} aria-hidden="true">
      {day.before.length > 1 && <path className="rk-day-before" d={strokePath(day.before, rowRise)} />}
      {day.since.length > 1 && <path className="rk-day-since" d={strokePath(day.since, rowRise)} />}
    </svg>
  );
}
