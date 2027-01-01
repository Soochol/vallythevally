import { useContext, useMemo } from "react";
import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import { direction } from "../../lib/format";
import { WatchDayContext } from "../watch/dayContext";
import { averageShape, dayPoints, type DayShape, rowRise, strokePath } from "../watch/dayLine";

const LEAST_WEIGHT = 1;

function DayGraph({ shape, rate }: { readonly shape: DayShape | null; readonly rate: number | null }) {
  const day = useContext(WatchDayContext);
  const points = useMemo(() => (shape === null ? [] : dayPoints(shape, day, rate)), [shape, day, rate]);
  const last = points.at(-1);
  return (
    <span className="thm-day" data-day-line="" aria-hidden="true">
      {last !== undefined && (
        <>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            <path className="thm-day-base" d="M0 50H100" />
            <path className="thm-day-stroke" data-tone={direction(last.rate)} d={strokePath(points, rowRise)} />
          </svg>
          <i className="thm-day-dot" data-tone={direction(last.rate)} style={{ top: `${50 - rowRise(last.rate) * 46}%` }} />
        </>
      )}
    </span>
  );
}

export function ThemeLine({ members, rate }: { readonly members: readonly HeatmapBoardMember[]; readonly rate: number | null }) {
  const day = useContext(WatchDayContext);
  const shape = useMemo(() => {
    const traded = new Map(members.map((member) => [member.symbol, member.tradedMillionWon ?? 0]));
    return averageShape(day, [...traded.keys()], (code) => Math.max(traded.get(code) ?? 0, LEAST_WEIGHT));
  }, [day, members]);
  return <DayGraph shape={shape} rate={rate} />;
}

export function MemberLine({ member }: { readonly member: HeatmapBoardMember }) {
  const day = useContext(WatchDayContext);
  return <DayGraph shape={day.lines.get(member.symbol) ?? null} rate={member.changeRate} />;
}
