import type { MarketFearGreedDay } from "../../../api/generated/MarketFearGreedDay";
import { bandOf, dayBefore, GAUGE, gaugeArc, gaugeSpot, MONTH, MOOD_BANDS, moodColor } from "./fearGreed";
import { MOOD_LIGHT_SHAPE } from "./marketLight";
import "./fearGreed.css";

const BAND_GAP = 1.2;

function MonthPath({ from, to }: { from: number; to: number }) {
  const start = gaugeSpot(from, GAUGE.pathRadius);
  return (
    <g className="fg-month">
      <path d={gaugeArc(Math.min(from, to), Math.max(from, to), GAUGE.pathRadius)} />
      <circle cx={start.x} cy={start.y} r="2.5" />
    </g>
  );
}

function Gauge({ score, monthAgo }: { score: number; monthAgo: number | null }) {
  const band = bandOf(score);
  const spot = gaugeSpot(score, GAUGE.radius);
  return (
    <svg className="fg-gauge" viewBox={`0 0 ${GAUGE.width} ${GAUGE.height}`} aria-hidden="true">
      {MOOD_BANDS.map((each) => (
        <path key={each.label} className="fg-band" data-on={each === band ? "" : undefined} d={gaugeArc(each.from + BAND_GAP, each.to - BAND_GAP, GAUGE.radius)} style={{ stroke: moodColor((each.from + each.to) / 2) }} />
      ))}
      {monthAgo !== null && <MonthPath from={monthAgo} to={score} />}
      <circle className="fg-spot" cx={spot.x} cy={spot.y} r="5" />
      <text className="fg-score" x={GAUGE.centerX} y={GAUGE.scoreBaseline}>{Math.round(score)}</text>
      <text className="fg-word" x={GAUGE.centerX} y={GAUGE.wordBaseline}>{band.label}</text>
      <text x="0" y={GAUGE.wordBaseline}>공포</text>
      <text x={GAUGE.width} y={GAUGE.wordBaseline} textAnchor="end">탐욕</text>
    </svg>
  );
}

export function FearGreed({ days, latest, picked, open, onToggle }: { days: readonly MarketFearGreedDay[]; latest: MarketFearGreedDay; picked: MarketFearGreedDay | null; open: boolean; onToggle: () => void }) {
  const monthAgo = picked === null ? dayBefore(days, MONTH) : null;
  return (
    <>
      <span className="fg-light" aria-hidden="true" data-on={open ? "" : undefined} style={{ clipPath: MOOD_LIGHT_SHAPE }} />
      <button type="button" className="fg-open" aria-label={`공포와 탐욕 ${Math.round(latest.score)} ${bandOf(latest.score).label}`} aria-pressed={open} onClick={onToggle}>
        <Gauge score={(picked ?? latest).score} monthAgo={monthAgo?.score ?? null} />
      </button>
    </>
  );
}
