import { type ReactNode, useMemo, useRef } from "react";
import type { StockStory } from "../../api/generated/StockStory";
import { formatPercent, formatPrice } from "../../lib/format";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { normalizeDay } from "../../journal/historyPlan";
import { useTodayKst } from "../replay-fills/useReplayFills";
import { type AfterSpan, answerOf, whenText } from "./afterModel";
import { type Announcement, priceSince, type PriceSince, profitChange } from "./sceneModel";
import { type DayClose, daysInRange, dayName, quarterName, type QuarterValue } from "./stockPageModel";
import { StorySources } from "./StorySources";
import { QuarterTable } from "./StoryTables";
import { SinceTable } from "./PriceTables";

const HEIGHT = 190;
const TOP_ROOM = 26;
const AXIS_ROOM = 26;
const SHOWN_BARS = 8;
const WIDEST_BAR = 30;
const YEAR_BACK = 4;
const EDGE = 6;

function ProfitBars({ quarters, width }: { readonly quarters: readonly QuarterValue[]; readonly width: number }) {
  const shown = quarters.slice(-SHOWN_BARS);
  const values = shown.map(({ value }) => value);
  const [least, most] = [Math.min(0, ...values), Math.max(0, ...values)];
  const yOf = (value: number) => TOP_ROOM + ((most - value) / (most - least || 1)) * (HEIGHT - TOP_ROOM - AXIS_ROOM);
  const step = width / shown.length;
  const bar = Math.min(WIDEST_BAR, step - EDGE);
  return (
    <svg className="stock-now-plot" role="img" aria-label="분기 영업이익" width={width} height={HEIGHT}>
      {shown.map((quarter, index) => {
        const { value } = quarter;
        const middle = (index + 0.5) * step;
        const isLast = index === shown.length - 1;
        const isNamed = isLast || index === shown.length - 1 - YEAR_BACK;
        const top = Math.min(yOf(value), yOf(0));
        return (
          <g key={quarterName(quarter)} data-lit={isLast}>
            <rect data-bar x={middle - bar / 2} y={top} width={bar} height={Math.max(2, Math.abs(yOf(value) - yOf(0)))} rx={3} />
            {isNamed && <text data-strong x={middle} y={top - 8} textAnchor="middle">{formatSignedWon(value)}</text>}
            {isNamed && <text x={middle} y={HEIGHT - 6} textAnchor="middle">{String(quarter.year).slice(2)}년 {quarter.quarter}분기</text>}
          </g>
        );
      })}
    </svg>
  );
}

function PriceLine({ since: { days, rate }, width }: { readonly since: PriceSince; readonly width: number }) {
  const closes = days.map(({ close }) => close);
  const [lowest, highest] = [Math.min(...closes), Math.max(...closes)];
  const xOf = (index: number) => EDGE + (index / (days.length - 1)) * (width - 2 * EDGE);
  const yOf = (close: number) => TOP_ROOM + EDGE + ((highest - close) / (highest - lowest || 1)) * (HEIGHT - TOP_ROOM - AXIS_ROOM - 4 * EDGE);
  const [first, last] = [days[0]!, days.at(-1)!];
  const firstLabel = yOf(first.close) + (rate > 0 ? 20 : -12);
  return (
    <svg className="stock-now-plot" role="img" aria-label={`${dayName(first.date)}부터 주가 ${formatPercent(rate)}`} width={width} height={HEIGHT} data-side={toneOf(rate)}>
      <path d={closes.map((close, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(close).toFixed(1)}`).join("")} />
      <circle cx={xOf(0)} cy={yOf(first.close)} r={5} />
      <circle cx={xOf(days.length - 1)} cy={yOf(last.close)} r={5} />
      <text data-strong x={0} y={firstLabel}>{formatPrice(first.close, false)}</text>
      <text data-strong x={width} y={yOf(last.close) - 12} textAnchor="end">{formatPrice(last.close, false)}</text>
      <text x={0} y={HEIGHT - 6}>{dayName(first.date)}</text>
      <text x={width} y={HEIGHT - 6} textAnchor="end">{dayName(last.date)}</text>
    </svg>
  );
}

function NowPlot({ children }: { readonly children: (width: number) => ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage);
  return <div ref={stage} className="stock-plot" style={{ minHeight: HEIGHT }}>{width > 0 && children(width)}</div>;
}

interface Props {
  readonly story: StockStory;
  readonly days: readonly DayClose[];
  readonly profits: readonly QuarterValue[];
}

export function NowSection({ story, days, profits, revenues, scened }: Props & { readonly revenues: readonly QuarterValue[]; readonly scened: boolean }) {
  const tabled = useMediaQuery(PHONE_QUERY);
  const since = useMemo(() => priceSince(daysInRange(days.filter(({ date }) => date <= story.date), "1y"), story.type), [days, story]);
  const change = profitChange(profits);
  if (story.why === null) return null;
  return (
    <section className="page-section stock-section" aria-label="지금은 왜 이런가">
      <h2 className="page-section-title">지금은 왜 이런가</h2>
      <p className="stock-lead">{story.why}</p>
      {tabled && !scened && (
        <>
          <QuarterTable profits={profits} revenues={revenues} />
          {since !== null && <SinceTable since={since} />}
        </>
      )}
      {!tabled && <div className="stock-two">
        {change !== null && (
          <div>
            <p className="stock-now-size">{change.value}</p>
            <p className="stock-note">{change.note}</p>
            <NowPlot>{(width) => <ProfitBars quarters={profits} width={width} />}</NowPlot>
          </div>
        )}
        {since !== null && (
          <div>
            <p className="stock-now-size" data-side={toneOf(since.rate)}>{formatPercent(since.rate)}</p>
            <p className="stock-note">주가, {since.note}</p>
            <NowPlot>{(width) => <PriceLine since={since} width={width} />}</NowPlot>
          </div>
        )}
      </div>}
    </section>
  );
}

interface OpenQuestionsProps {
  readonly story: StockStory;
  readonly span: AfterSpan;
  readonly announcements: readonly Announcement[];
}

export function OpenQuestions({ story, span, announcements }: OpenQuestionsProps) {
  const today = normalizeDay(useTodayKst());
  if (story.questions.length === 0) return null;
  const asked = story.questions.map((question) => ({ question, answer: answerOf(question, span, announcements) }));
  return (
    <section className="page-section stock-section" aria-label="아직 정해지지 않은 것">
      <h2 className="page-section-title">아직 정해지지 않은 것</h2>
      <ul className="stock-open">
        {asked.toSorted((a, b) => Number(b.answer !== null) - Number(a.answer !== null)).map(({ question, answer }) => (
          <li key={question.title}>
            <div>
              <h3 className="page-part-title">{question.title}</h3>
              <p className="stock-note" data-strong={answer !== null || undefined}>{answer === null ? whenText(question, span, announcements, today) : `${dayName(answer.date)}에 답이 나왔습니다`}</p>
              <StorySources story={story} ids={question.sources} />
            </div>
            {answer === null ? (
              <dl>
                <div><dt>확인된 것</dt><dd>{question.known}</dd></div>
                <div><dt>아직 모르는 것</dt><dd>{question.unknown}</dd></div>
              </dl>
            ) : (
              <dl>
                <div><dt>나온 답</dt><dd data-strong>{answer.text}</dd></div>
                <div data-past><dt>글을 쓸 때</dt><dd>{question.unknown}</dd></div>
              </dl>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
