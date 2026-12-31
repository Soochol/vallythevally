import { useRef } from "react";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import { formatPrice } from "../../lib/format";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatSignedWon, stockFigures, type YearRange } from "../symbol-card/symbolCardModel";
import { SectionHead } from "./SectionHead";
import { profitHeadline, quarterName, type QuarterValue, RECENT_QUARTERS } from "./stockPageModel";

const HEIGHT = 300;
const TOP_ROOM = 24;
const BOTTOM_ROOM = 28;
const LOSS_ROOM = 20;
const WIDEST_BAR = 28;
const BAR_SHARE = 0.55;
const FEWEST_BAR_ROOM = 48;
const SHOWN_FIGURES: ReadonlySet<string> = new Set(["PER", "PBR"]);

function ProfitBars({ quarters, width }: { readonly quarters: readonly QuarterValue[]; readonly width: number }) {
  const shown = quarters.slice(-Math.max(RECENT_QUARTERS, Math.floor(width / FEWEST_BAR_ROOM)));
  const values = shown.map(({ value }) => value);
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
  const floor = HEIGHT - BOTTOM_ROOM - (lowest < 0 ? LOSS_ROOM : 0);
  const yOf = (value: number) => TOP_ROOM + ((highest - value) / (highest - lowest || 1)) * (floor - TOP_ROOM);
  const room = width / shown.length;
  const barWidth = Math.min(WIDEST_BAR, room * BAR_SHARE);
  return (
    <svg className="stock-profit-plot" role="img" aria-label={`분기 영업이익, ${shown.map((quarter) => `${quarterName(quarter)} ${formatSignedWon(quarter.value)}`).join(", ")}`} width={width} height={HEIGHT}>
      {shown.map((quarter, index) => {
        const middle = room * (index + 0.5);
        const { value } = quarter;
        return (
          <g key={quarterName(quarter)} data-recent={index >= shown.length - RECENT_QUARTERS ? "" : undefined} data-loss={value < 0 ? "" : undefined}>
            <rect x={middle - barWidth / 2} y={Math.min(yOf(0), yOf(value))} width={barWidth} height={Math.max(1, Math.abs(yOf(value) - yOf(0)))} rx={3} />
            <text data-strong="" x={middle} y={value < 0 ? yOf(value) + 16 : yOf(value) - 8} textAnchor="middle">{formatSignedWon(value)}</text>
            <text x={middle} y={HEIGHT - 4} textAnchor="middle">{String(quarter.year).slice(2)}.{quarter.quarter}Q</text>
          </g>
        );
      })}
      <line x1={0} x2={width} y1={yOf(0)} y2={yOf(0)} />
    </svg>
  );
}

function ProfitStage({ quarters }: { readonly quarters: readonly QuarterValue[] }) {
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage);
  return <div ref={stage} className="stock-plot">{width > 0 && <ProfitBars quarters={quarters} width={width} />}</div>;
}

interface Props {
  readonly quarters: readonly QuarterValue[];
  readonly debtRatio: QuarterValue | null;
  readonly facts: Fundamentals | undefined;
  readonly range: YearRange | null;
}

export function NumbersSection({ quarters, debtRatio, facts, range }: Props) {
  const figures = [
    ...(facts === undefined ? [] : stockFigures(facts).filter(([name, value]) => SHOWN_FIGURES.has(name) && value !== "—")),
    ...(debtRatio === null ? [] : [["부채비율", `${Math.round(debtRatio.value)}%`] as const]),
  ];
  const hasSide = figures.length > 0 || range !== null;
  if (quarters.length === 0 && !hasSide) return null;
  return (
    <section className="page-section stock-section" aria-label="실적과 가치">
      <SectionHead name="실적과 가치" headline={profitHeadline(quarters)} />
      <div className="stock-two" data-numbers={quarters.length > 0 && hasSide ? "" : undefined}>
        {quarters.length > 0 && (
          <div>
            <p className="stock-note">분기 영업이익. 밝은 막대는 최근 네 분기입니다</p>
            <ProfitStage quarters={quarters} />
          </div>
        )}
        {hasSide && (
          <div>
            {figures.length > 0 && <dl className="stock-figures">{figures.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
            {range !== null && (
              <div className="stock-year-range" data-testid="stock-year-range">
                <p><span>52주 가격 범위</span><b>{range.story}</b></p>
                <i><u style={{ left: `${range.spot * 100}%` }} /></i>
                <p><span>최저 {formatPrice(range.low, false)}</span><span>최고 {formatPrice(range.high, false)}</span></p>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
