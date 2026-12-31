import { useMemo, useRef, useState } from "react";
import { TipDrop } from "../../overlay/TipDrop";
import { smoothPath, type GraphPoint } from "../income/incomeGraph";
import { dayShortLabel, formatCompactWon, formatMinutes, formatPct, formatWon } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { pnlColor, pnlTone } from "../pnlTone";
import { useBoxSize } from "../useBoxSize";
import { PATH_BEFORE_MINUTES } from "./minuteBars";
import type { SimulationContext } from "./ruleEngine";
import { evidenceOf, type ChaseEvidence, type CoolEvidence, type HoursEvidence, type PricePath, type RuleEvidence, type StopEvidence } from "./ruleEvidence";
import { DAY_END, DAY_START, type RuleSpec } from "./ruleModel";

const HEIGHT = 264;
const AXIS_Y = HEIGHT - 4;
const MANY_LINES = 30;

type OpenTrade = (trade: JournalTrade) => void;

interface FigureProps<E extends RuleEvidence> {
  readonly evidence: E;
  readonly width: number;
  readonly onOpen: OpenTrade;
}

function TradeDot({ trade, pnl, x, y, r, onOpen }: { trade: JournalTrade; pnl: number; x: number; y: number; r: number; onOpen: OpenTrade }) {
  const dot = useRef<SVGCircleElement>(null);
  const [pointed, setPointed] = useState(false);
  return (
    <>
      <circle ref={dot} className="jrn-rule-dot" cx={x} cy={y} r={r} fill={pnlColor(pnl)} onClick={() => onOpen(trade)} onPointerEnter={() => setPointed(true)} onPointerLeave={() => setPointed(false)} />
      {pointed && (
        <TipDrop anchor={() => dot.current?.getBoundingClientRect()} placement="top" contentKey={trade.id}>
          <div className="jrn-income-point">
            {`${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)} ${trade.name}`}
            <b className={pnlTone(pnl)}>{`${formatWon(pnl)}원`}</b>
          </div>
        </TipDrop>
      )}
    </>
  );
}

function HoursFigure({ evidence: { from, to, dots }, width, onOpen }: FigureProps<HoursEvidence>) {
  const middle = 118;
  const minutes = dots.map(({ minute }) => minute);
  const first = Math.min(540, ...minutes);
  const last = Math.max(930, ...minutes);
  const strongest = Math.max(1, ...dots.map(({ pnl }) => Math.abs(pnl)));
  const xOf = (minute: number): number => 10 + ((Math.min(last, Math.max(first, minute)) - first) / (last - first)) * (width - 20);
  const every = last - first > 480 ? 120 : 60;
  const ticks = Array.from({ length: Math.floor(last / every) - Math.ceil(first / every) + 1 }, (_, index) => (Math.ceil(first / every) + index) * every);
  return (
    <>
      <rect className="jrn-rule-shade" x={xOf(from) - 10} width={xOf(to) - xOf(from) + 20} y={0} height={236} />
      <line className="jrn-income-zero" x1={0} x2={width} y1={middle} y2={middle} />
      {dots.map(({ trade, minute, pnl, inside }) => {
        const x = xOf(minute);
        const y = middle - (pnl / strongest) * 98;
        return (
          <g key={trade.id} opacity={inside ? 1 : 0.42}>
            <line x1={x} x2={x} y1={middle} y2={y} stroke={pnlColor(pnl)} strokeWidth={2} strokeOpacity={0.4} />
            <TradeDot trade={trade} pnl={pnl} x={x} y={y} r={(5 + 4 * Math.sqrt(Math.abs(pnl) / strongest)) * (dots.length > 120 ? 0.62 : 1)} onOpen={onOpen} />
          </g>
        );
      })}
      {ticks.map((minute) => (
        <text key={minute} x={xOf(minute)} y={AXIS_Y} textAnchor={xOf(minute) < 20 ? "start" : xOf(minute) > width - 20 ? "end" : "middle"}>{formatMinutes(minute)}</text>
      ))}
    </>
  );
}

function ChaseFigure({ evidence: { paths, average }, width }: FigureProps<ChaseEvidence>) {
  const known = [0, ...paths.flat().filter((value) => value !== null)];
  const high = Math.max(...known);
  const low = Math.min(...known);
  const right = width - 84;
  const lastIndex = average.length - 1;
  const xOf = (index: number): number => (right * index) / lastIndex;
  const yOf = (value: number): number => 34 + ((high - value) / (high - low || 1)) * (HEIGHT - 74);
  const lineOf = (path: PricePath, from: number, to: number): string =>
    smoothPath(path.flatMap((value, index): readonly GraphPoint[] => (value === null || index < from || index > to ? [] : [{ x: xOf(index), y: yOf(value) }])));
  const entry = PATH_BEFORE_MINUTES;
  const end = average.findLastIndex((value) => value !== null);
  const ended = average[end] ?? 0;
  const faint = paths.length > MANY_LINES ? 0.1 : 0.28;
  return (
    <>
      <line className="jrn-rule-drop" x1={xOf(entry)} x2={right} y1={yOf(0)} y2={yOf(0)} />
      {paths.map((path, index) => (
        <g key={index} fill="none" strokeWidth={1.25} strokeOpacity={faint}>
          <path d={lineOf(path, 0, entry)} stroke="var(--up)" />
          <path d={lineOf(path, entry, lastIndex)} stroke={pnlColor(ended)} />
        </g>
      ))}
      <path className="jrn-rule-strong" d={lineOf(average, 0, entry)} stroke="var(--up)" />
      <path className="jrn-rule-strong" d={lineOf(average, entry, end)} stroke={pnlColor(ended)} />
      {end > entry && (
        <>
          <circle cx={xOf(end)} cy={yOf(ended)} r={5} fill={pnlColor(ended)} />
          <text x={xOf(end) + 14} y={yOf(ended) - 3}>{`${end - entry}분 뒤`}</text>
          <text data-strong="" x={xOf(end) + 14} y={yOf(ended) + 14}>{formatPct(ended)}</text>
        </>
      )}
      <circle cx={xOf(entry)} cy={yOf(0)} r={6.5} fill="var(--text)" />
      <text data-strong="" textAnchor="middle" x={xOf(entry)} y={yOf(0) - 14}>산 때</text>
      <text x={0} y={AXIS_Y}>10분 전</text>
      <text textAnchor="middle" x={xOf(entry)} y={AXIS_Y}>산 때</text>
      <text textAnchor="middle" x={xOf(entry + 15)} y={AXIS_Y}>15분 뒤</text>
      <text textAnchor="end" x={right} y={AXIS_Y}>30분 뒤</text>
    </>
  );
}

function CoolFigure({ evidence: { minutes, pairs }, width, onOpen }: FigureProps<CoolEvidence>) {
  const left = 190;
  const strongest = Math.max(1, ...pairs.map(({ pnl }) => Math.abs(pnl)));
  const xOf = (minute: number): number => left + ((width - left - 170) * minute) / minutes;
  const step = Math.min(72, (HEIGHT - 40) / pairs.length);
  const top = (HEIGHT - 30 - step * pairs.length) / 2;
  return (
    <>
      <rect className="jrn-rule-shade" x={left} width={xOf(minutes) - left} y={0} height={HEIGHT - 28} />
      <line x1={left} x2={left} y1={0} y2={HEIGHT - 28} stroke="var(--down)" strokeWidth={1.5} />
      {pairs.map(({ trade, pnl, before, beforePnl, gap }, index) => {
        const y = top + step * (index + 0.5);
        const x = Math.max(left + 14, xOf(gap));
        const r = 6 + 5 * Math.sqrt(Math.abs(pnl) / strongest);
        return (
          <g key={trade.id}>
            <text textAnchor="end" x={left - 16} y={y - 3}>{before.name}</text>
            <text data-strong="" textAnchor="end" x={left - 16} y={y + 14}>{formatCompactWon(beforePnl)}</text>
            <line x1={left} x2={x} y1={y} y2={y} stroke={pnlColor(pnl)} strokeWidth={2.5} strokeLinecap="round" />
            <TradeDot trade={trade} pnl={pnl} x={x} y={y} r={r} onOpen={onOpen} />
            <text x={x + r + 10} y={y - 3}>{`${gap}분 뒤 ${trade.name}`}</text>
            <text data-strong="" x={x + r + 10} y={y + 14}>{formatCompactWon(pnl)}</text>
          </g>
        );
      })}
      <text textAnchor="middle" x={left} y={AXIS_Y}>잃은 때</text>
      <text textAnchor="middle" x={xOf(minutes)} y={AXIS_Y}>{`${minutes}분`}</text>
    </>
  );
}

interface NamedEnd {
  readonly left: number;
  readonly top: number;
  readonly right: number;
}

const LABELLED_PATHS = 4;
const LABEL_HEIGHT = 24;

function StopFigure({ evidence: { percent, paths }, width, onOpen }: FigureProps<StopEvidence>) {
  const right = width - 150;
  const longest = Math.max(1, ...paths.map(({ minutes }) => minutes));
  const values = paths.flatMap((path) => path.values);
  const high = Math.max(0.3 - percent, ...values);
  const low = Math.min(...values);
  const xOf = (path: StopEvidence["paths"][number], index: number): number => (right * path.minutes * index) / Math.max(1, path.values.length - 1) / longest;
  const yOf = (value: number): number => 14 + ((high - value) / (high - low || 1)) * (HEIGHT - 52);
  const named: NamedEnd[] = [];
  const lines = paths.map((path) => path.values.map((value, index) => ({ x: xOf(path, index), y: yOf(value) })));
  const crossed = (label: NamedEnd, own: number): boolean =>
    lines.some((points, order) => order !== own && points.some(({ x, y }) => x > label.left && x < label.right && y > label.top && y < label.top + LABEL_HEIGHT));
  return (
    <>
      <rect className="jrn-rule-shade" x={0} width={right} y={yOf(-percent)} height={HEIGHT - 30 - yOf(-percent)} />
      <line className="jrn-rule-drop" x1={0} x2={right + 12} y1={yOf(-percent)} y2={yOf(-percent)} />
      <text x={right + 18} y={yOf(-percent) + 4}>{formatPct(-percent, percent % 1 === 0 ? 0 : 1)}</text>
      {paths.map((path, order) => (
        <path
          key={path.trade.id}
          className="jrn-rule-strong"
          d={smoothPath(lines[order]!)}
          stroke="var(--down)"
          strokeWidth={order === 0 ? undefined : 1.5}
          strokeOpacity={order === 0 ? 1 : 0.38}
        />
      ))}
      {paths.map((path, order) => {
        const x = xOf(path, path.values.length - 1);
        const y = yOf(path.values.at(-1)!);
        const label = { left: x + 12, top: y - 12, right: x + 54 + path.trade.name.length * 12 };
        const covered = named.some((each) => label.left < each.right && each.left < label.right && Math.abs(label.top - each.top) < LABEL_HEIGHT)
          || (Math.abs(y - yOf(-percent)) < 14 && label.right > right);
        const shown = order < LABELLED_PATHS && !covered && !crossed(label, order);
        if (shown) named.push(label);
        return (
          <g key={path.trade.id}>
            <TradeDot trade={path.trade} pnl={path.pnl} x={x} y={y} r={order === 0 ? 6.5 : 4.5} onOpen={onOpen} />
            {shown && <text data-strong={order === 0 ? "" : undefined} x={label.left} y={y + 4}>{`${path.trade.name} ${path.minutes}분`}</text>}
          </g>
        );
      })}
      <text x={0} y={AXIS_Y}>{`${percent}% 내린 때`}</text>
      <text textAnchor="end" x={right} y={AXIS_Y}>{`${longest}분 뒤`}</text>
    </>
  );
}

function Figure(props: FigureProps<RuleEvidence>) {
  const { evidence } = props;
  switch (evidence.kind) {
    case "hours":
      return <HoursFigure {...props} evidence={evidence} />;
    case "chase":
      return <ChaseFigure {...props} evidence={evidence} />;
    case "cool":
      return <CoolFigure {...props} evidence={evidence} />;
    case "stop":
      return <StopFigure {...props} evidence={evidence} />;
  }
}

function hoursLabel(from: number, to: number): string {
  if (from <= DAY_START) return `${formatMinutes(to)} 전`;
  return to >= DAY_END ? `${formatMinutes(from)} 뒤` : `${formatMinutes(from)} ~ ${formatMinutes(to)}`;
}

function headOf(evidence: RuleEvidence): { readonly title: string; readonly note: string; readonly total: number | null } {
  switch (evidence.kind) {
    case "hours":
      return { title: `${hoursLabel(evidence.from, evidence.to)}에 산 ${evidence.count}건 중 ${evidence.lost}건을 잃었습니다`, note: "", total: evidence.total };
    case "chase":
      return { title: `${evidence.count}번 따라 사서 ${evidence.lost}번 잃었습니다`, note: `5분 사이 ${evidence.percent}% 넘게 오른 뒤`, total: evidence.total };
    case "cool":
      return { title: `잃고 평균 ${evidence.averageGap}분 만에 다시 샀습니다`, note: `${evidence.minutes}분 안에 다시 산 ${evidence.count}건`, total: evidence.total };
    case "stop":
      return { title: `평균 ${evidence.averageLate}분 늦게 팔았습니다`, note: `${evidence.percent}% 내린 뒤에도 ${evidence.count}건을 더 들고 있었습니다`, total: null };
  }
}

interface Props {
  readonly spec: RuleSpec;
  readonly trades: readonly JournalTrade[];
  readonly context: SimulationContext;
  readonly onOpen: OpenTrade;
}

export function RuleEvidenceFigure({ spec, trades, context, onOpen }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const { width } = useBoxSize(box);
  const evidence = useMemo(() => evidenceOf(spec, trades, context), [spec, trades, context]);
  if (evidence === null) return null;
  const { title, note, total } = headOf(evidence);
  return (
    <figure className="jrn-rule-evidence" data-testid="journal-rule-evidence">
      <figcaption>
        <b>{title}</b>
        <span>
          {note}
          {note !== "" && total !== null && " · "}
          {total !== null && <span className={pnlTone(total)}>{`${formatWon(total)}원`}</span>}
        </span>
      </figcaption>
      <div ref={box} className="jrn-rule-figure">
        {width > 0 && (
          <svg role="img" aria-label={title}>
            <Figure evidence={evidence} width={width} onOpen={onOpen} />
          </svg>
        )}
      </div>
    </figure>
  );
}
