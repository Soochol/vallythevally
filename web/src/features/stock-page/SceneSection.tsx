import { type MouseEvent, type PointerEvent, useMemo, useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { StockStory } from "../../api/generated/StockStory";
import { formatPercent, formatPrice } from "../../lib/format";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { useElementSize } from "../heatmap-page/useElementSize";
import { toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { Segmented } from "../ui/Segmented";
import { dateTicks, INDEX_CODE } from "./marketModel";
import { type QuarterSpan, quartersOf, quarterSpans, SCENE_SPANS, type Scene, scenePeriod, scenePriceNote, sceneProfit, type SceneSpan, type SceneWindow, sceneWindow } from "./sceneModel";
import { type DayClose, datedName, type QuarterValue } from "./stockPageModel";
import { StorySources } from "./StorySources";
import { QuarterTable, SceneTable } from "./StoryTables";
import { useIndexCloses, useInvestorYear } from "./useStockPageData";

const NARROW_WIDTH = 700;
const NAME_Y = 20;
const TOP_ROOM = 34;
const LINE_TOP = 56;
const AXIS_ROOM = 30;
const RIGHT_ROOM = 10;
const PROFIT_LABEL_ROOM = 44;
const BAR_GAP = 2;
const LEAST_BAR = 2;
const NAME_CHARACTER = 13;
const NAME_ROOM = 30;
const PRICE_ROOM = 90;
const BACK_ROUND = 10;

interface PlotProps {
  readonly shown: SceneWindow;
  readonly at: number;
  readonly onPick: (scene: number) => void;
  readonly quarters: readonly QuarterSpan[];
  readonly lit: readonly QuarterSpan[];
  readonly span: SceneSpan;
  readonly width: number;
}

function ScenePlot({ shown: { days, scenes }, at, onPick, quarters, lit, span, width }: PlotProps) {
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const narrow = width < NARROW_WIDTH;
  const [height, lineFloor, floor] = narrow ? [330, 200, 300] : [430, 276, 400];
  const closes = days.map(({ close }) => Math.log(close));
  const [lowest, highest] = [Math.min(...closes), Math.max(...closes)];
  const xOf = (index: number) => (index / (days.length - 1)) * (width - RIGHT_ROOM);
  const yOf = (index: number) => LINE_TOP + ((highest - closes[index]!) / (highest - lowest || 1)) * (lineFloor - LINE_TOP);
  const pathOf = (from: number, to: number) => closes.slice(from, to + 1).map((_, offset) => `${offset === 0 ? "M" : "L"}${xOf(from + offset).toFixed(1)} ${yOf(from + offset).toFixed(1)}`).join("");

  const profits = quarters.flatMap(({ value }) => (value === null ? [] : [value]));
  const [least, most] = [Math.min(0, ...profits), Math.max(0, ...profits)];
  const barTop = lineFloor + PROFIT_LABEL_ROOM + 12;
  const barY = (value: number) => barTop + ((most - value) / (most - least || 1)) * (floor - barTop);

  const scene = scenes[at]!;
  const end = { x: xOf(scene.to), y: yOf(scene.to) };
  const atRight = end.x > width - PRICE_ROOM;
  const sceneAt = (index: number) => scenes.findLastIndex(({ from }) => index >= from);

  const indexAt = (event: MouseEvent<SVGSVGElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    return Math.max(0, Math.min(days.length - 1, Math.round((x / (width - RIGHT_ROOM)) * (days.length - 1))));
  };
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const index = indexAt(event);
    const day = days[index]!;
    const quarter = quarters.find(({ from, to }) => index >= from && index <= to);
    setPointed(index);
    showTip(event, day.date, () => (
      <>
        <TipTitle>{datedName(day.date)}</TipTitle>
        <TipRow name="종가">{formatPrice(day.close, false)}</TipRow>
        {quarter !== undefined && quarter.value !== null && <TipRow name={`${quarter.quarter}분기 영업이익`}>{formatSignedWon(quarter.value)}</TipRow>}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };

  return (
    <>
      <svg className="stock-scene-plot" role="img" aria-label={`${scene.text.name} 동안 주가 ${formatPercent(scene.rate)}`} width={width} height={height} onPointerMove={point} onPointerLeave={leave} onClick={(event) => onPick(sceneAt(indexAt(event)))} data-testid="stock-scene-plot">
        <rect data-here x={xOf(scene.base)} y={TOP_ROOM} width={end.x - xOf(scene.base)} height={floor - TOP_ROOM} rx={BACK_ROUND} />
        {scenes.map(({ text, base, to }, index) => {
          const room = xOf(to) - xOf(base);
          const isNamed = !narrow && room > text.name.length * NAME_CHARACTER + NAME_ROOM;
          return <text key={text.from} data-scene={index === at ? "here" : ""} x={(xOf(base) + xOf(to)) / 2} y={NAME_Y} textAnchor="middle">{isNamed ? `${index + 1}. ${text.name}` : index + 1}</text>;
        })}
        <path d={pathOf(0, days.length - 1)} data-rest />
        {scenes.slice(0, at).map((past) => <path key={past.text.from} d={pathOf(past.base, past.to)} data-tone={toneOf(past.rate)} data-past />)}
        <path key={`${span}-${at}`} d={pathOf(scene.base, scene.to)} data-tone={toneOf(scene.rate)} data-drawn pathLength={1} />
        {pointed !== null && <line x1={xOf(pointed)} x2={xOf(pointed)} y1={TOP_ROOM} y2={floor} />}
        <circle cx={end.x} cy={end.y} r={6} />
        <text data-price x={atRight ? end.x - 4 : end.x + 12} y={end.y + (scene.rate > 0 ? -14 : 24)} textAnchor={atRight ? "end" : "start"}>{formatPrice(days[scene.to]!.close, false)}</text>
        {profits.length > 0 && <text x={0} y={lineFloor + PROFIT_LABEL_ROOM - 14}>분기 영업이익</text>}
        {quarters.map((quarter) => {
          const { year, quarter: number, from, to, value } = quarter;
          const isLit = lit.includes(quarter);
          const [left, room] = [xOf(from) + BAR_GAP / 2, xOf(to) - xOf(from) - BAR_GAP];
          if (room <= 0) return null;
          const middle = left + room / 2;
          if (value === null) return span === "year" && profits.length > 0 && room > NAME_ROOM ? <text key={`${year}-${number}`} x={middle} y={floor - 8} textAnchor="middle">발표 전</text> : null;
          const [top, bottom] = [Math.min(barY(value), barY(0)), Math.max(barY(value), barY(0))];
          const showsValue = span === "year" ? room > NAME_ROOM : isLit && (lit[0] === quarter || lit.at(-1) === quarter);
          return (
            <g key={`${year}-${number}`} data-lit={isLit}>
              <rect data-bar x={left} y={top} width={room} height={Math.max(LEAST_BAR, bottom - top)} rx={3} />
              {showsValue && <text x={middle} y={top - 7} textAnchor="middle">{formatSignedWon(value)}</text>}
            </g>
          );
        })}
        {dateTicks(days.map(({ date }) => date), span === "year" ? "month" : "year", xOf, width - AXIS_ROOM).map(({ index, label }) => <text key={index} x={xOf(index)} y={height - 6}>{label}</text>)}
      </svg>
      {tip}
    </>
  );
}

interface Props {
  readonly story: StockStory;
  readonly market: Market;
  readonly days: readonly DayClose[];
  readonly profits: readonly QuarterValue[];
  readonly revenues: readonly QuarterValue[];
}

function SceneText({ story, scene, number, period, profit, priceNote }: { readonly story: StockStory; readonly scene: Scene; readonly number: number; readonly period: string; readonly profit: ReturnType<typeof sceneProfit>; readonly priceNote: string }) {
  const { title, happened, thought, sources } = scene.text;
  return (
    <div className="stock-scene" data-testid="stock-scene" aria-live="polite">
      <div>
        <p className="stock-note">{number}. {period}</p>
        <h3 className="stock-scene-title">{title}</h3>
        <StorySources story={story} ids={sources} />
      </div>
      <dl>
        <div><dt>생긴 일</dt><dd>{happened}</dd></div>
        <div><dt>시장의 생각</dt><dd data-strong>{thought}</dd></div>
        {profit !== null && <div><dt>영업이익</dt><dd><b>{profit.value}</b><small>{profit.note}</small></dd></div>}
        <div><dt>주가</dt><dd><b data-side={toneOf(scene.rate)}>{formatPercent(scene.rate)}</b><small>{priceNote}</small></dd></div>
      </dl>
    </div>
  );
}

function ToldScene({ story, scene }: { readonly story: StockStory; readonly scene: Scene }) {
  const { title, happened, thought, sources } = scene.text;
  return (
    <div className="stock-scene" data-told data-testid="stock-scene" aria-live="polite">
      <div>
        <h3 className="stock-scene-title">{title}</h3>
        <StorySources story={story} ids={sources} />
      </div>
      <dl>
        <div><dt>생긴 일</dt><dd>{happened}</dd></div>
        <div><dt>시장의 생각</dt><dd data-strong>{thought}</dd></div>
      </dl>
    </div>
  );
}

export function SceneSection({ story, market, days, profits, revenues }: Props) {
  const tabled = useMediaQuery(PHONE_QUERY);
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage, !tabled);
  const [wanted, setWanted] = useState<SceneSpan>("year");
  const [at, setAt] = useState(0);
  const windows = useMemo(() => ({ year: sceneWindow(days, story.yearScenes, story.date), "five-years": sceneWindow(days, story.fiveYearScenes, story.date) }), [days, story]);
  const spans = SCENE_SPANS.filter(({ value }) => windows[value] !== null);
  const span = windows[wanted] === null ? (spans[0]?.value ?? wanted) : wanted;
  const shown = windows[span];
  const index = useIndexCloses(INDEX_CODE[market], "five-years").data;
  const investors = useInvestorYear(story.code).data;
  const quarters = useMemo(() => (shown === null ? [] : quarterSpans(shown.days, profits)), [shown, profits]);
  if (shown === null) return null;
  const spot = Math.min(at, shown.scenes.length - 1);
  const scene = shown.scenes[spot]!;
  const lit = quartersOf(scene, quarters);
  const label = SCENE_SPANS.find(({ value }) => value === span)!.label;
  return (
    <section className="stock-section" aria-label="지나온 흐름">
      <div className="stock-figure-bar">
        <h2 className="page-section-title">{label} 동안 무슨 일이 있었나</h2>
        <div className="stock-figure-controls">
          {!tabled && <div className="stock-scene-steps">
            <button type="button" className="btn" aria-disabled={spot === 0} onClick={() => setAt(Math.max(0, spot - 1))}>이전</button>
            <span>{spot + 1} / {shown.scenes.length}</span>
            <button type="button" className="btn" aria-disabled={spot === shown.scenes.length - 1} onClick={() => setAt(Math.min(shown.scenes.length - 1, spot + 1))}>다음</button>
          </div>}
          {spans.length > 1 && <Segmented label="흐름 기간" size="sm" value={span} onChange={(next) => { setWanted(next); setAt(0); }} options={spans} />}
        </div>
      </div>
      {tabled ? (
        <>
          <SceneTable shown={shown} span={span} at={spot} investors={investors} onPick={setAt} />
          <ToldScene story={story} scene={scene} />
          <QuarterTable profits={profits} revenues={revenues} />
        </>
      ) : (
        <>
          <div ref={stage} className="stock-plot" style={{ minHeight: 330 }}>
            {width > 0 && <ScenePlot shown={shown} at={spot} onPick={setAt} quarters={quarters} lit={lit} span={span} width={width} />}
          </div>
          <SceneText story={story} scene={scene} number={spot + 1} period={scenePeriod(shown, scene, span)} profit={sceneProfit(lit, profits)} priceNote={scenePriceNote(shown, scene, market, index, investors)} />
        </>
      )}
    </section>
  );
}
