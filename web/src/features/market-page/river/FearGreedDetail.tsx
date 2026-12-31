import { memo, type PointerEvent, useId, useMemo, useState } from "react";
import type { MarketFearGreedDay } from "../../../api/generated/MarketFearGreedDay";
import { formatLevel } from "../marketFormat";
import { bandOf, dayBefore, MONTH, MOOD_READINGS, moodColor, moodStory, oddMonthTicks, type ReadingKey } from "./fearGreed";

const CURVE = { width: 1000, height: 100, top: 3, bottom: 82 } as const;
const LAST_TICK_SHARE = 0.97;
const PAST = [
  { label: "어제", calendarDays: 1 },
  { label: "1주 전", calendarDays: 7 },
  { label: "한 달 전", calendarDays: MONTH },
  { label: "1년 전", calendarDays: 365 },
] as const;

const dateText = (date: string): string => {
  const [year, month, day] = date.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
};

const scoreOf = (day: MarketFearGreedDay, reading: ReadingKey | null): number => (reading === null ? day.score : day.readings[reading].score);

function heightsOf(days: readonly MarketFearGreedDay[]): readonly number[] {
  const levels = days.map(({ kospi }) => kospi);
  const [low, high] = [Math.min(...levels), Math.max(...levels)];
  return levels.map((level) => CURVE.top + (high === low ? 0.5 : (high - level) / (high - low)) * (CURVE.bottom - CURVE.top));
}

const Curve = memo(function Curve({ days, heights, reading }: { days: readonly MarketFearGreedDay[]; heights: readonly number[]; reading: ReadingKey | null }) {
  const id = useId();
  const last = Math.max(1, days.length - 1);
  const line = heights.map((y, at) => `${at === 0 ? "M" : "L"}${((at / last) * CURVE.width).toFixed(1)} ${y.toFixed(2)}`).join("");
  return (
    <svg viewBox={`0 0 ${CURVE.width} ${CURVE.height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}mood`} gradientUnits="userSpaceOnUse" x1="0" x2={CURVE.width} y1="0" y2="0">
          {days.map((day, at) => <stop key={day.date} offset={at / last} style={{ stopColor: moodColor(scoreOf(day, reading)) }} />)}
        </linearGradient>
        <linearGradient id={`${id}fade`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopOpacity="0.5" />
          <stop offset="1" stopOpacity="0.1" />
        </linearGradient>
        <mask id={`${id}mask`} className="fg-fade" maskUnits="userSpaceOnUse" x="0" y="0" width={CURVE.width} height={CURVE.height}>
          <rect width={CURVE.width} height={CURVE.height} fill={`url(#${id}fade)`} />
        </mask>
      </defs>
      <path d={`${line}V${CURVE.height}H0Z`} fill={`url(#${id}mood)`} mask={`url(#${id}mask)`} />
      <path className="fg-line" d={line} stroke={`url(#${id}mood)`} />
    </svg>
  );
});

export function FearGreedDetail({ days, latest, picked, onPick }: { days: readonly MarketFearGreedDay[]; latest: MarketFearGreedDay; picked: MarketFearGreedDay | null; onPick: (day: MarketFearGreedDay | null) => void }) {
  const [reading, setReading] = useState<ReadingKey | null>(null);
  const heights = useMemo(() => heightsOf(days), [days]);
  const ticks = useMemo(() => oddMonthTicks(days), [days]);
  const last = Math.max(1, days.length - 1);
  const shown = picked ?? latest;
  const at = days.indexOf(shown);
  const left = `${(at / last) * 100}%`;
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    onPick(days[Math.round(share * (days.length - 1))] ?? null);
  };
  return (
    <section className="fg-detail" aria-label="공포와 탐욕 1년">
      <header className="fg-story mk-num">
        <h3>{picked === null ? moodStory(latest.score, dayBefore(days, MONTH)?.score ?? null) : dateText(picked.date)}</h3>
        {picked !== null ? (
          <>
            <span>{bandOf(picked.score).label}<b>{Math.round(picked.score)}</b></span>
            <span>코스피<b>{formatLevel(picked.kospi)}</b></span>
          </>
        ) : (
          PAST.map(({ label, calendarDays }) => {
            const day = calendarDays === 1 ? days.at(-2) : dayBefore(days, calendarDays);
            return day && <span key={label}>{label}<b>{Math.round(day.score)}</b></span>;
          })
        )}
      </header>
      <div className="fg-year">
        <div className="fg-curve" role="img" aria-label="코스피 1년과 그날의 공포와 탐욕" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => onPick(null)}>
          <Curve days={days} heights={heights} reading={reading} />
          {picked !== null && <span className="fg-cursor" style={{ left }} />}
          <span className="fg-dot" style={{ left, top: `${heights[at]}%`, background: moodColor(scoreOf(shown, reading)) }} />
        </div>
        <div className="fg-months mk-num" aria-hidden="true">
          {ticks.filter((tick) => tick.at / last < LAST_TICK_SHARE).map((tick) => <span key={tick.at} style={{ left: `${(tick.at / last) * 100}%` }}>{tick.month}월</span>)}
        </div>
      </div>
      <div className="fg-readings mk-num" role="group" aria-label="점수를 만드는 재료">
        {MOOD_READINGS.map(({ key, label, detail }) => {
          const { score } = shown.readings[key];
          return (
            <button key={key} type="button" className="fg-reading" aria-pressed={reading === key} onClick={() => setReading((held) => (held === key ? null : key))}>
              <span className="fg-reading-name"><strong>{label}</strong><small>{detail(shown.readings)}</small></span>
              <span className="fg-track" aria-hidden="true"><i style={{ left: `${score}%`, background: moodColor(score) }} /></span>
              <b style={{ color: moodColor(score) }}>{Math.round(score)}</b>
            </button>
          );
        })}
      </div>
    </section>
  );
}
