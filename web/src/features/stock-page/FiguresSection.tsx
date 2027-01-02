import { useMemo, useRef, useState } from "react";
import type { CompanyInventory } from "../../api/generated/CompanyInventory";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { Select } from "../menu/Select";
import { EmptyState, Skeleton } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import { FigureBars, FigureStage } from "./FigurePlot";
import { FigureTable, InventoryTable, PeerTimesTable, ValuationTable } from "./FigureTables";
import { type CompanyBook, type FigureKey, figureNote, figuresHeadline, formatFigure, formatTimes, newestQuarter, PAIRS, periodName, type PerShareStep, QUESTIONS, ROW_NAMES, type RowKey, type Span, spansOf, sumsRecentYear, type ValuationKey, type ValuationDay, valuationDays, valuationSummary, yearBefore } from "./figuresModel";
import { InventoryBars } from "./InventoryBars";
import { inventoryNote, inventoryQuarters, segmentChoices, shownParts, WHOLE_COMPANY } from "./inventoryModel";
import { rangeName } from "./marketModel";
import { SectionHead } from "./SectionHead";
import { type DayClose, daysInRange, periodText, type ThemePeers } from "./stockPageModel";
import { usePeerFacts } from "./useStockPageData";
import { PeerTimesPlot, ValuationPlot } from "./ValuationPlot";

const SPANS = [{ value: "quarters", label: "분기" }, { value: "years", label: "연간" }] as const;
const VIEWS = [{ value: "price", label: "주가와 함께" }, { value: "theme", label: "테마 비교" }] as const;
const VALUATION_RANGES = (["1y", "3y", "5y"] as const).map((id) => ({ value: id, label: rangeName(id) }));
type View = (typeof VIEWS)[number]["value"];
type ValuationRange = (typeof VALUATION_RANGES)[number]["value"];

const isValuation = (row: RowKey): row is ValuationKey => row === "per" || row === "pbr";

interface RowText {
  readonly value: string;
  readonly before: string;
}

function figureRow(book: CompanyBook, figure: FigureKey, newest: string | null): RowText | null {
  const [span] = spansOf(book, figure);
  const series = span === undefined ? [] : book[span][figure];
  const last = series.at(-1);
  if (last === undefined) return null;
  const before = yearBefore(series);
  const period = periodName(last);
  const past = before === null ? null : `1년 전 ${formatFigure(figure, before.value)}`;
  return { value: formatFigure(figure, last.value), before: [sumsRecentYear(figure, span!) ? "네 분기 합" : null, period === newest ? null : period, past].filter((text) => text !== null).join(", ") };
}

function valuationRow(days: readonly ValuationDay[], key: ValuationKey): RowText | null {
  const last = days.at(-1);
  if (last === undefined || last.base === null) return null;
  const textOf = ({ times }: ValuationDay) => (times === null ? (key === "per" ? "적자" : "자본 잠식") : formatTimes(times));
  const before = daysInRange(days, "1y")[0];
  return { value: textOf(last), before: before === undefined || before.base === null ? "" : `1년 전 ${textOf(before)}` };
}

interface Props {
  readonly code: SymbolCode;
  readonly chosen: RowKey;
  readonly onChoose: (row: RowKey) => void;
  readonly book: CompanyBook;
  readonly inventories: readonly CompanyInventory[];
  readonly isPending: boolean;
  readonly steps: readonly PerShareStep[];
  readonly days: readonly DayClose[];
  readonly peers: ThemePeers | null;
}

export function FiguresSection({ code, chosen, onChoose, book, inventories, isPending, steps, days, peers }: Props) {
  const [span, setSpan] = useState<Span>("quarters");
  const [view, setView] = useState<View>("price");
  const [range, setRange] = useState<ValuationRange>("5y");
  const [segment, setSegment] = useState(WHOLE_COMPANY);
  const figureTop = useRef<HTMLDivElement>(null);
  const tabled = useMediaQuery(PHONE_QUERY);
  const valued = useMemo(() => ({ per: valuationDays(days, steps, "per"), pbr: valuationDays(days, steps, "pbr") }), [days, steps]);
  const newestPeriod = newestQuarter(book);
  const newest = newestPeriod === undefined ? null : periodName(newestPeriod);
  const groups = QUESTIONS.map(({ title, rows }) => ({
    title,
    rows: rows.flatMap((key) => {
      const text = isValuation(key) ? valuationRow(valued[key], key) : figureRow(book, key, newest);
      return text === null ? [] : [{ key, ...text }];
    }),
  })).filter(({ rows }) => rows.length > 0);
  const keys = groups.flatMap(({ rows }) => rows.map(({ key }) => key));
  const shown = keys.includes(chosen) ? chosen : keys[0];
  const showsTheme = shown !== undefined && isValuation(shown) && view === "theme" && peers !== null;
  const facts = usePeerFacts(peers, showsTheme);

  if (shown === undefined) {
    return (
      <section className="page-section stock-section" aria-label="기본적 지표" id="stock-figures">
        <SectionHead name="기본적 지표" headline={null} />
        {isPending ? <Skeleton label="실적을 불러오는 중" shape="chart" minHeight={430} /> : <EmptyState title="재무 자료가 없습니다">공시된 재무제표가 들어오면 보입니다.</EmptyState>}
      </section>
    );
  }

  const pick = (key: RowKey) => {
    onChoose(key);
    const top = figureTop.current;
    if (top !== null && top.getBoundingClientRect().top < parseFloat(getComputedStyle(top).scrollMarginTop)) top.scrollIntoView({ block: "start" });
  };

  const segments = segmentChoices(inventories);
  const shownSegment = segments.find(({ value }) => value === segment) ?? { value: WHOLE_COMPANY, label: "회사 전체" };
  const quarters = inventoryQuarters(inventories, shownSegment.value);
  const inventory = shown === "inventory" ? quarters : null;
  const pair = isValuation(shown) ? undefined : PAIRS[shown];
  const spans = isValuation(shown) ? [] : spansOf(book, shown);
  const shownSpan = spans.includes(span) ? span : spans[0] ?? span;
  const inRange = isValuation(shown) ? daysInRange(valued[shown], range) : [];
  const firstBase = inRange.findIndex(({ base }) => base !== null);
  const valuedDays = inRange.slice(Math.max(0, firstBase));
  const note = shown === "inventory" ? inventoryNote(quarters) : !isValuation(shown) ? figureNote(book, shown, shownSpan)
    : showsTheme ? "테마에서 거래대금이 큰 종목끼리 견줍니다. 적자인 종목은 뺐습니다"
    : valuationSummary(valuedDays, shown, periodText(valuedDays, range));
  const peerTimes = !isValuation(shown) ? [] : (facts.data ?? []).flatMap((peer) => {
    const times = peer.facts[shown];
    return times === null || times <= 0 ? [] : [{ name: peer.name, times, isSelf: peer.code === code }];
  }).toSorted((a, b) => b.times - a.times);

  const waiting = facts.isPending ? <Skeleton label="테마 종목을 불러오는 중" shape="chart" minHeight={430} />
    : peerTimes.length === 0 ? <EmptyState title="견줄 종목이 없습니다">테마 종목의 값을 받지 못했습니다.</EmptyState>
    : null;
  const table = inventory !== null ? <InventoryTable quarters={inventory} label={shownSegment.label} />
    : !isValuation(shown) ? <FigureTable book={book} span={shownSpan} figure={shown} />
    : !showsTheme ? <ValuationTable valuation={shown} days={valuedDays} range={range} />
    : waiting ?? <PeerTimesTable valuation={shown} peers={peerTimes} />;
  const plot = (width: number) => (inventory !== null ? <InventoryBars quarters={inventory} label={shownSegment.label} width={width} />
    : !isValuation(shown) ? <FigureBars book={book} span={shownSpan} figure={shown} width={width} />
    : !showsTheme ? <ValuationPlot valuation={shown} days={valuedDays} range={range} width={width} />
    : waiting ?? <PeerTimesPlot valuation={shown} peers={peerTimes} width={width} />);
  const repeatsShown = shown === "inventory" || (isValuation(shown) && !showsTheme);

  return (
    <section className="page-section stock-section" aria-label="기본적 지표" id="stock-figures">
      <SectionHead name="기본적 지표" headline={tabled ? null : figuresHeadline(book)} />
      <div ref={figureTop} className="stock-figure-bar">
        <p className="stock-figure-name" data-testid="stock-figure-name">
          <b>{ROW_NAMES[shown]}</b>
          {!tabled && inventory !== null && shownParts(inventory).map(({ key, name }) => <span key={key} data-part={key}>{name}</span>)}
          {!tabled && pair?.names.map((name, index) => <span key={name} data-tone-of={index === 0 ? "first" : "second"}>{name}</span>)}
        </p>
        <div className="stock-figure-controls">
          {inventory !== null && segments.length > 0 && <Select<string> label="재고를 볼 부문" className="page-select" value={shownSegment.value} options={segments} onChange={setSegment} />}
          {isValuation(shown) && !showsTheme && <Segmented label="지표 기간" size="sm" value={range} onChange={(next) => setRange(next)} options={VALUATION_RANGES} />}
          {isValuation(shown) && peers !== null && <Segmented label="보는 방법" size="sm" value={view} onChange={(next) => setView(next)} options={VIEWS} />}
          {spans.length > 1 && <Segmented label="분기와 연간" size="sm" value={shownSpan} onChange={(next) => setSpan(next)} options={SPANS} />}
        </div>
      </div>
      {tabled ? <div className="stock-figure-table">{table}</div> : <FigureStage>{plot}</FigureStage>}
      {!(tabled && repeatsShown) && <p className="stock-figure-note">{note}</p>}
      <p className="stock-note">{newest !== null && `${newest} 기준입니다. `}줄을 누르면 위 {tabled ? "표" : "그래프"}가 바뀝니다</p>
      <div className="stock-questions">
        {groups.map(({ title, rows }) => (
          <div key={title}>
            <h3 className="page-part-title">{title}</h3>
            {rows.map(({ key, value, before }) => (
              <button key={key} type="button" className="stock-figure-row" aria-pressed={key === shown} onClick={() => pick(key)}>
                <span>{ROW_NAMES[key]}</span>
                <b>{value}</b>
                <small>{before}</small>
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
