import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { direction, formatPercent } from "../../lib/format";
import { useWatchQuote } from "../../stores/watchQuote";
import { DIRECTION_TEXT } from "../list/listRow";
import { averageShape, type DayPoint, dayPoints, type DayShape, fillPath, rowRise, strokePath } from "./dayLine";
import { DayInkContext, WatchDayContext } from "./dayContext";
import { useGroupSummary } from "./groupSummary";
import { useOpeningQuote } from "./useOpeningQuote";

const FLAT_RATE = 0.005;
const toneOf = (rate: number) => (Math.abs(rate) < FLAT_RATE ? "flat" : direction(rate));
const heightOf = (rate: number) => `${50 - rowRise(rate) * 46}%`;

const strokeInk = (ink: string) => `watch-day-stroke${ink}`;
const fillInk = (ink: string) => `watch-day-fill${ink}`;

export function DayLineInks() {
  const ink = useContext(DayInkContext);
  return (
    <svg className="watch-day-inks" aria-hidden="true">
      <defs>
        <linearGradient id={strokeInk(ink)} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
          <stop offset="0.5" className="watch-day-ink-up" />
          <stop offset="0.5" className="watch-day-ink-down" />
        </linearGradient>
        <linearGradient id={fillInk(ink)} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
          <stop offset="0" className="watch-day-ink-up" stopOpacity="0.4" />
          <stop offset="0.5" className="watch-day-ink-up" stopOpacity="0.03" />
          <stop offset="0.5" className="watch-day-ink-down" stopOpacity="0.03" />
          <stop offset="1" className="watch-day-ink-down" stopOpacity="0.4" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function useSymbolPoints(code: SymbolCode): readonly DayPoint[] {
  const day = useContext(WatchDayContext);
  const { priced, awaitsPrice } = useOpeningQuote(code, useWatchQuote(code).quote);
  const live = priced !== undefined && Number.isFinite(priced.changeRate) ? priced.changeRate : null;
  const line = day.lines.get(code);
  return useMemo(() => (line === undefined || awaitsPrice ? [] : dayPoints(line, day, live)), [line, day, live, awaitsPrice]);
}

export function DayLineCell({ code }: { readonly code: SymbolCode }) {
  const points = useSymbolPoints(code);
  const ink = useContext(DayInkContext);
  const last = points.at(-1);
  return (
    <span className="watch-day" data-day-line="" aria-hidden="true">
      {last !== undefined && (
        <>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            <path className="watch-day-base" d="M0 50H100" />
            <path d={fillPath(points, rowRise)} fill={`url(#${fillInk(ink)})`} />
            <path className="watch-day-stroke" d={strokePath(points, rowRise)} stroke={`url(#${strokeInk(ink)})`} />
          </svg>
          <i className="watch-day-dot" data-tone={toneOf(last.rate)} style={{ left: "100%", top: heightOf(last.rate) }} />
        </>
      )}
    </span>
  );
}

export function DayLineBackdrop({ code }: { readonly code: SymbolCode }) {
  const points = useSymbolPoints(code);
  const ink = useContext(DayInkContext);
  if (points.length === 0) return null;
  return (
    <svg className="watch-day-backdrop" data-day-backdrop="" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={fillPath(points, rowRise)} fill={`url(#${fillInk(ink)})`} />
    </svg>
  );
}

interface MemoAverageProps {
  readonly name: string;
  readonly codes: readonly SymbolCode[];
  readonly template: React.CSSProperties;
  readonly withLine: boolean;
}

export function MemoAverage({ name, codes, template, withLine }: MemoAverageProps) {
  const day = useContext(WatchDayContext);
  const { avgChangeRate } = useGroupSummary(codes);
  const shape = useMemo<DayShape | null>(() => (withLine ? averageShape(day, codes) : null), [withLine, day, codes]);
  const points = useMemo(() => (shape === null ? [] : dayPoints(shape, day, avgChangeRate)), [shape, day, avgChangeRate]);
  const lane = useRef<HTMLSpanElement>(null);
  const priced = avgChangeRate !== null;
  const [crowded, setCrowded] = useState(false);
  useLayoutEffect(() => {
    const row = lane.current?.parentElement;
    if (!row) return;
    const measure = () => {
      const line = lane.current?.querySelector("[data-day-line]");
      const text = row.querySelector<HTMLElement>(".watch-memo-text");
      if (!line || text === null) return setCrowded(false);
      setCrowded(text.getBoundingClientRect().left + text.scrollWidth + 8 > line.getBoundingClientRect().left);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [name, withLine, priced]);
  if (avgChangeRate === null) return null;
  return (
    <span ref={lane} className="watch-memo-lane" style={template} data-crowded={crowded ? "" : undefined} title="아래 종목의 평균 등락률" aria-hidden="true">
      {withLine && (
        <span className="watch-day" data-day-line="">
          {points.length > 0 && (
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              <path className="watch-day-stroke" data-tone={toneOf(avgChangeRate)} d={strokePath(points, rowRise)} />
            </svg>
          )}
        </span>
      )}
      <span className={`watch-memo-average ${DIRECTION_TEXT[direction(avgChangeRate)]}`}>{formatPercent(avgChangeRate)}</span>
    </span>
  );
}
