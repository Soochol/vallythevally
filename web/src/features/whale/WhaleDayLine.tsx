import { memo, type PointerEvent, useMemo, useRef, useState } from "react";
import { formatWonShort } from "../../lib/won";
import { TipDrop } from "../overlay/TipDrop";
import { nearestPoint, riseOf, splitPoints, tonePaths, type WhaleLines, type WonPoint, wonPoints } from "./whaleLine";

const TONES = ["up", "down"] as const;

const clockOf = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(Math.floor(minute % 60)).padStart(2, "0")}`;

function Part({ points, rise, faded }: { points: readonly WonPoint[]; rise: (won: number) => number; faded: boolean }) {
  return (
    <g data-faded={faded ? "" : undefined}>
      {TONES.map((tone) => {
        const { stroke, fill } = tonePaths(points, rise, tone);
        return stroke !== "" && <g key={tone} data-tone={tone}><path className="wh-line-fill" d={fill} /><path className="wh-line-stroke" d={stroke} /></g>;
      })}
    </g>
  );
}

export const WhaleDayLine = memo(function WhaleDayLine({ lines, netWon, liveWon, recentMinutes }: {
  readonly lines: WhaleLines | null;
  readonly netWon: readonly number[] | undefined;
  readonly liveWon: number;
  readonly recentMinutes: number | null;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [aimed, setAimed] = useState<number | null>(null);
  const points = useMemo(() => (lines === null || netWon === undefined ? [] : wonPoints(netWon, lines, liveWon)), [lines, netWon, liveWon]);
  if (lines === null || points.length === 0) return <span className="wh-line" aria-hidden="true" />;
  const span = lines.endMinute - lines.startMinute;
  const rise = riseOf(points);
  const { before, since } = splitPoints(points, recentMinutes === null ? 0 : 1 - recentMinutes / span);
  const pointed = aimed === null ? null : nearestPoint(points, aimed);
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const box = root.current!.getBoundingClientRect();
    setAimed(Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width))));
  };
  const anchor = () => {
    const box = root.current?.getBoundingClientRect();
    const left = box && box.left + box.width * (pointed?.x ?? 0);
    return box && { left: left!, right: left!, top: box.top, bottom: box.bottom };
  };
  return (
    <span ref={root} className="wh-line" data-testid="whale-line" aria-hidden="true" onPointerMove={onPointerMove} onPointerLeave={() => setAimed(null)}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path className="wh-line-zero" d={`M0 ${rise(0).toFixed(2)}H100`} />
        {before.length > 1 && <Part points={before} rise={rise} faded />}
        <Part points={since} rise={rise} faded={false} />
      </svg>
      {pointed !== null && (
        <TipDrop anchor={anchor} placement="top-center" follows contentKey="whale-line">
          {`${clockOf(lines.startMinute + pointed.x * span)}까지 ${formatWonShort(pointed.won, true)}`}
        </TipDrop>
      )}
    </span>
  );
});
