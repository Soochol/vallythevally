import { useMemo } from "react";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { useMediaQuery } from "../../../lib/media";
import { tickRuleOf } from "../../../lib/tick";
import { formatKstClockSeconds } from "../../../lib/time";
import type { ReplayEngine } from "../../../replay/replayEngine";
import type { ActiveTickReplayState } from "../../../stores/replay";
import { useOrderSettings, useTradeHighlightThreshold } from "../../../stores/ui";
import { useSymbolInfo } from "../../../api/queries";
import { regularStrip } from "../../book/bookModel";
import type { ReplayView } from "../../book-replay/replay";
import { TableView } from "../../brokers/TableView";
import { useBrokerDay } from "../../brokers/useBrokerDay";
import { LadderFooter, TotalFigure } from "../../market-window/LadderFooter";
import { replayInfoSlot, replayTradeSlot } from "../../market-window/LadderSlots";
import { buildDefaultLadder, ROWS_ABOVE_BASE } from "../../market-window/ladder";
import { PriceLadder } from "../../market-window/PriceLadder";
import { placeInfoItems, replayInfoItems } from "../../market-window/quoteInfo";
import { useInfoPager } from "../../market-window/useLadderMarket";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { ProgramTable } from "../../program/ProgramTable";
import { ladderFillsOf } from "../../replay-fills/rowFills";
import { projectTickReplayBook, projectTickReplayProgram, projectTickReplayTrades, sameBookFrame, sameProgramFrame, sameTradesFrame } from "../../tick-replay/projections";
import { useTickReplayFrame } from "../../tick-replay/scope";
import { TradeRow } from "../../trades/TradeRow";
import { ColHead } from "../../ui/ColHead";
import { DOW_KO, dayOfWeek, dayShortLabel, formatPct, formatWon, toneClass } from "../journalEngine";
import { compactDay, dayOfMoment, holdingAt, ladderFillsOfDay, secondOfMoment } from "./moments";
import { sameSecond } from "./ReplayTransport";
import type { StudioReplay } from "./useStudioReplay";
import "../../trades/trades.css";
import "../../brokers/brokers.css";

const NO_BOUNDS = { lower: null, upper: null } as const;
const SHOWN_TRADES = 40;
const TALL_QUERY = "(height >= 62rem)";
const LOW_QUERY = "(height < 60rem)";
const nothing = () => {};

function useLadderSize(): "compact" | "ultra" | undefined {
  const tall = useMediaQuery(TALL_QUERY);
  const low = useMediaQuery(LOW_QUERY);
  return tall ? undefined : low ? "ultra" : "compact";
}

type PastBook = Extract<ReplayView, { kind: "past" }>;

function Holding({ replay, at, price }: { readonly replay: StudioReplay; readonly at: number; readonly price: number | null }) {
  const holding = holdingAt(replay.fills, at);
  if (holding === null) return <p className="jrn-hold" data-testid="journal-replay-holding"><span className="jrn-mute">보유 없음</span></p>;
  const profit = price === null ? null : (price - holding.average) * holding.quantity;
  const tone = profit === null ? "" : toneClass(profit);
  return (
    <p className="jrn-hold" data-testid="journal-replay-holding">
      <span className="jrn-mute">내 보유</span>
      <span>{`${holding.quantity.toLocaleString("ko-KR")}주`}</span>
      <span className="jrn-mute">평단</span>
      <span>{formatWon(holding.average, false)}</span>
      {profit !== null && price !== null && (
        <b className={tone ? `jrn-${tone}` : ""}>{`${formatWon(profit)}원 ${formatPct((price / holding.average - 1) * 100)}`}</b>
      )}
    </p>
  );
}

function PastLadder({ code, replay, book }: { readonly code: SymbolCode; readonly replay: StudioReplay; readonly book: PastBook }) {
  const { divider, skipSpreadGap, rate } = useOrderSettings();
  const threshold = useTradeHighlightThreshold();
  const kind = useSymbolInfo(code).data?.kind ?? null;
  const density = useLadderSize();
  const pager = useInfoPager();
  const { asks, bids, totalAsk, totalBid } = book.book;
  const { previousClose, dayPrices, lastPrice, trades, at } = book;
  const tickRule = useMemo(() => tickRuleOf(kind, [...asks, ...bids].map((level) => level.price)), [kind, asks, bids]);
  const rows = useMemo(
    () => buildDefaultLadder({ asks, bids, lastPrice, previousClose, bounds: NO_BOUNDS, skipSpreadGap, tickRule }),
    [asks, bids, lastPrice, previousClose, skipSpreadGap, tickRule],
  );
  const lines = placeInfoItems(rows, replayInfoItems({ previousClose, dayPrices }, pager.flipped));
  const fills = ladderFillsOf(ladderFillsOfDay(replay.fills, dayOfMoment(at)), "fill", tickRule, secondOfMoment(at), replay.speed);
  const totals = regularStrip({ ask: totalAsk, bid: totalBid });
  const view = { kind: "replay", at, gap: false } as const;
  return (
    <div className="bk" data-replay="past" data-testid="journal-replay-book" data-ladder-density={density} data-rate-hidden={rate ? undefined : ""}>
      <div className="bk-ladder" data-divider={divider ? "" : undefined}>
        <PriceLadder
          rows={rows}
          firstBidIndex={ROWS_ABOVE_BASE}
          previousClose={previousClose}
          dayPrices={dayPrices}
          limits={NO_BOUNDS}
          expectedPrice={null}
          rateShown={rate}
          rowSlots={{ infoCard: replayInfoSlot(lines, pager), infoLineCount: lines.length, bottomLeft: replayTradeSlot(trades, previousClose, threshold) }}
          fills={fills}
        />
      </div>
      <LadderFooter
        className="mw-strip"
        view={view}
        ask={totals.ask}
        bid={totals.bid}
        onToggle={nothing}
        left={<TotalFigure testId="journal-total-ask" side="ask" view={view} value={totals.ask} description={null} />}
        right={<TotalFigure testId="journal-total-bid" side="bid" view={view} value={totals.bid} description={null} />}
      />
      <Holding replay={replay} at={at} price={lastPrice} />
    </div>
  );
}

interface PartProps {
  readonly replay: StudioReplay;
  readonly active: ActiveTickReplayState;
  readonly engine: ReplayEngine;
}

function BookPart({ code, replay, active, engine }: PartProps & { readonly code: SymbolCode }) {
  const frame = useTickReplayFrame(engine, sameBookFrame);
  const book = projectTickReplayBook(active, frame);
  if (book.kind === "past") return <PastLadder code={code} replay={replay} book={book} />;
  return <div className="jrn-side-wait">{frame?.buffering === true ? <Skeleton label="호가를 불러오는 중" rows={10} /> : <EmptyState title={book.kind === "none" ? book.reason : ""} />}</div>;
}

function TradesPart({ replay, active, engine }: PartProps) {
  const frame = useTickReplayFrame(engine, sameTradesFrame);
  const threshold = useTradeHighlightThreshold();
  const view = projectTickReplayTrades(active, frame, 0);
  const mine = useMemo(() => {
    const day = frame === null || active.session === null ? null : dayOfMoment(active.session.dayStartUnix);
    return new Set(day === null ? [] : ladderFillsOfDay(replay.fills, day).map((fill) => `${fill.side}|${fill.price}|${fill.secondOfDay}`));
  }, [replay.fills, active.session, frame === null]);
  return (
    <section className="jrn-side-part tr-window" aria-label="체결">
      <h3>체결 {view.kind === "past" && view.strength !== null && <small>{`강도 ${view.strength.toFixed(0)}%`}</small>}</h3>
      {view.kind !== "past" ? <p className="jrn-side-none">{view.kind === "none" ? view.reason : ""}</p> : view.entries.length === 0 ? <p className="jrn-side-none">아직 체결이 없습니다</p> : (
        <div className="tr-table" role="table" aria-label="체결">
          <ColHead className="tr-head" role="row"><span role="columnheader">시각</span><span role="columnheader">가격</span><span role="columnheader">수량</span></ColHead>
          <div className="tr-tape">
            {view.entries.slice(0, SHOWN_TRADES).map((entry) =>
              entry.kind === "gap" ? <div key={entry.key} className="tr-gap" role="row">끊김</div> : (
                <div key={entry.key} role="presentation" data-mine={mine.has(`${entry.side}|${entry.price}|${entry.secondOfDay}`) ? "" : undefined}>
                  <TradeRow row={entry} previousClose={view.previousClose} thresholdWon={threshold} leaving={false} />
                </div>
              ),
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ProgramPart({ active, engine }: Omit<PartProps, "replay">) {
  const frame = useTickReplayFrame(engine, sameProgramFrame);
  const view = projectTickReplayProgram(active, frame);
  return (
    <section className="jrn-side-part pg" aria-label="프로그램 체결">
      <h3>프로그램 체결</h3>
      {view.kind === "past" && view.rowCount > 0
        ? <ProgramTable lines={view.lines} previousClose={view.previousClose} />
        : <p className="jrn-side-none">{view.kind === "none" ? view.reason : "아직 프로그램 체결이 없습니다"}</p>}
    </section>
  );
}

function BrokersPart({ code, today, active, engine }: Omit<PartProps, "replay"> & { readonly code: SymbolCode; readonly today: string }) {
  const frame = useTickReplayFrame(engine, sameSecond);
  const { date } = active.target;
  const day = useBrokerDay(code, date, date === compactDay(today), true, false, false);
  const snapshots = day.state.grid.snapshots;
  const at = active.session === null || frame === null ? null : active.session.dayStartUnix + Math.floor(frame.cursorMs / 1000);
  return (
    <section className="jrn-side-part jrn-side-brokers br" aria-label="거래원">
      <h3>거래원</h3>
      {day.failed ? <ErrorState message="거래원을 불러오지 못했습니다" retry={day.retry} />
        : snapshots.length > 0 ? <TableView snapshots={snapshots} cursor={at} testIdPrefix="journal-broker" />
        : <p className="jrn-side-none">{day.fetching ? "거래원을 불러오는 중입니다" : "이날 거래원 자료가 없습니다"}</p>}
    </section>
  );
}

function ColumnClock({ active, engine }: Omit<PartProps, "replay">) {
  const frame = useTickReplayFrame(engine, sameSecond);
  if (frame === null || active.session === null) return null;
  const at = active.session.dayStartUnix + Math.floor(frame.cursorMs / 1000);
  const day = dayOfMoment(at);
  return <time dateTime={new Date(at * 1000).toISOString()}>{`${dayShortLabel(day)} ${DOW_KO[dayOfWeek(day)]} ${formatKstClockSeconds(at)}`}</time>;
}

export function ReplayColumn({ code, today, replay }: { readonly code: SymbolCode; readonly today: string; readonly replay: StudioReplay }) {
  const { engine, run } = replay;
  const active = run?.active ?? null;
  return (
    <aside className="jrn-side-col" aria-label="호가 복기" data-testid="journal-replay-column" data-state={replay.source}>
      <header>
        <h2 className="page-part-title">10호가</h2>
        {engine !== null && active !== null && <ColumnClock active={active} engine={engine} />}
      </header>
      {engine === null || active === null ? (
        <div className="jrn-side-wait"><Skeleton label="호가를 불러오는 중" rows={12} /></div>
      ) : (
        <>
          <BookPart code={code} replay={replay} active={active} engine={engine} />
          <div className="jrn-side-pair">
            <TradesPart replay={replay} active={active} engine={engine} />
            <ProgramPart active={active} engine={engine} />
          </div>
          <BrokersPart code={code} today={today} active={active} engine={engine} />
        </>
      )}
    </aside>
  );
}
