import { type CSSProperties, isValidElement, memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { direction, type Direction, formatPrice, formatUnsignedPercent } from "../../lib/format";
import { PULSE_MS } from "../../lib/motion";
import { BellIcon } from "../../ui/icons";
import type { Rect } from "../../ui/position";
import { formatQuantity, withSign } from "./format";
import type { LadderBounds } from "./ladderMarket";
import { type BookLevel, type LadderRow, repeatedPrices, ROWS_ABOVE_BASE } from "./ladder";
import { markRapidSlide, replayChangeFade, replayGlow } from "./flash";
import { infoCardRows } from "./quoteInfo";
import { usePriceLinked, usePriceLinkSource } from "./PriceLinkScope";
import { FillMark } from "../replay-fills/FillMark";
import { boxFillStyle, fillAt, type FillCell, type FillMarkWidths, fillMarkWidths, type LadderFills, NO_FILL_SELLS, sameFillCell } from "../replay-fills/rowFills";

type FillZone = "box" | "card";

const cardWidthStyle = (card: FillMarkWidths) => ({ "--fill-card-full": card.full, "--fill-card-short": card.short }) as CSSProperties;

export interface LadderSlots {
  readonly left?: (row: LadderRow) => ReactNode;
  readonly right?: (row: LadderRow) => ReactNode;
}

export interface LadderRowSlots {
  readonly infoCard?: (rowCount: number) => ReactNode;
  readonly infoLineCount?: number;
  readonly bottomLeft?: (rowCount: number, fillSells: readonly number[]) => ReactNode;
}

export interface LadderMark {
  readonly price: number | null;
  readonly label: string;
}

export interface DayPrices {
  readonly open: number | null;
  readonly high: number | null;
  readonly low: number | null;
  readonly close?: number | null;
}

type DayTagKind = "open" | "high" | "low" | "close";

const DAY_TAG_TEXT: Readonly<Record<DayTagKind, string>> = { open: "시", high: "고", low: "저", close: "종" };

const DAY_TAG_PRIORITY: readonly DayTagKind[] = ["high", "low", "open", "close"];

const RENEW_MARK = "*";

const LONG_PRICE_WON = 1_000_000;

const hasLongPrice = (rows: readonly LadderRow[], previousClose: number | null): boolean =>
  (previousClose ?? 0) >= LONG_PRICE_WON || rows.some((row) => (row.price ?? 0) >= LONG_PRICE_WON);

function dayTagKey(price: number | null, repeat: boolean, dayPrices: DayPrices | null | undefined, renewed: ReadonlySet<DayTagKind>): string {
  if (price === null || repeat || !dayPrices) return "";
  const singlePriceDay = dayPrices.open === price && dayPrices.high === price && dayPrices.low === price;
  const kind = singlePriceDay ? "open" : DAY_TAG_PRIORITY.find((candidate) => dayPrices[candidate] === price);
  if (kind === undefined) return "";
  return renewed.has(kind) ? `${kind}${RENEW_MARK}` : kind;
}

const EMPTY_RENEWED: ReadonlySet<DayTagKind> = new Set();

export function useRenewedDayTags(dayPrices: DayPrices | null | undefined): ReadonlySet<DayTagKind> {
  const previous = useRef<DayPrices | null>(dayPrices ?? null);
  const [renewed, setRenewed] = useState<ReadonlySet<DayTagKind>>(EMPTY_RENEWED);
  const high = dayPrices?.high ?? null;
  const low = dayPrices?.low ?? null;
  useEffect(() => {
    const before = previous.current;
    previous.current = dayPrices ?? null;
    if (before === null) return;
    const changed = new Set<DayTagKind>();
    if (high !== null && before.high !== null && high > before.high) changed.add("high");
    if (low !== null && before.low !== null && low < before.low) changed.add("low");
    setRenewed(changed.size === 0 ? EMPTY_RENEWED : changed);
    if (changed.size === 0) return;
    const timer = setTimeout(() => setRenewed(EMPTY_RENEWED), PULSE_MS);
    return () => clearTimeout(timer);
  }, [high, low]);
  return renewed;
}

type LimitSide = "up" | "down";

const limitOfPrice = (price: number | null | undefined, limits: LadderBounds | null): LimitSide | null => {
  if (price === null || price === undefined || limits === null) return null;
  if (price === limits.upper) return "up";
  if (price === limits.lower) return "down";
  return null;
};

export function limitSideOf(rows: readonly LadderRow[], limits: LadderBounds | null): LimitSide | null {
  return limitOfPrice(rows.find((row) => row.current)?.price, limits);
}

export type PriceMenuOpener = (price: number, anchor: Rect) => void;

const NO_ALERTS: ReadonlySet<number> = new Set();

interface Props {
  readonly rows: readonly LadderRow[];
  readonly previousClose: number | null;
  readonly slots?: LadderSlots;
  readonly rowSlots?: LadderRowSlots;
  readonly mark?: LadderMark;
  readonly dayPrices?: DayPrices | null;
  readonly limits?: LadderBounds | null;
  readonly expectedPrice?: number | null;
  readonly firstBidIndex?: number;
  readonly rateShown?: boolean;
  readonly fills?: LadderFills | null;
  readonly onRowPointerEnter?: (price: number) => void;
  readonly onRowPointerLeave?: (price: number) => void;
  readonly onPriceClick?: (price: number) => void;
  readonly onPriceMenu?: PriceMenuOpener;
  readonly alertPrices?: ReadonlySet<number>;
  readonly ownOrders?: OwnOrders | null;
}

export interface OwnOrders {
  readonly buy: ReadonlyMap<number, number>;
  readonly sell: ReadonlyMap<number, number>;
}

const TONE = { up: "mw-up", down: "mw-down", flat: "" } as const;

type Flash = "up" | "down";

const flashOf = (change: number): Flash | undefined => (change === 0 ? undefined : change > 0 ? "up" : "down");

function OwnQuantity({ side, quantity }: { side: "ask" | "bid"; quantity: number | null }) {
  if (quantity === null) return null;
  const label = `내 ${side === "ask" ? "매도" : "매수"} 주문 ${quantity.toLocaleString("ko-KR")}주`;
  return <span className="mw-own" data-side={side} data-private="" data-testid="ladder-own-order" title={label} aria-label={label}>{formatQuantity(quantity)}</span>;
}

const Quantity = memo(function Quantity({ side, quantity, change, ratio, own, mark }: { side: "ask" | "bid"; quantity: number; change: number; ratio: number; own: number | null; mark: ReactNode }) {
  const flash = flashOf(change);
  const changeText = useRef<HTMLSpanElement>(null);
  const glow = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => markRapidSlide(bar.current), [ratio]);
  useLayoutEffect(() => {
    if (flash === undefined) return;
    replayChangeFade(changeText.current);
    replayGlow(glow.current);
  }, [quantity, change]);
  const value = <span key="value" className="mw-qty-value">{formatQuantity(quantity)}</span>;
  const changed = flash && <span key="change" ref={changeText} className="mw-qty-change" data-flash={flash}>{withSign(change, formatQuantity(Math.abs(change)))}</span>;
  const ownMark = <OwnQuantity key="own" side={side} quantity={own} />;
  return (
    <div className="mw-qty" data-side={side}>
      <i ref={bar} className="mw-qty-bar" style={{ transform: `scaleX(${ratio})` }}>
        {flash && <b ref={glow} className="mw-qty-glow" data-flash={flash} />}
      </i>
      {side === "ask" ? [ownMark, mark, changed, value] : [value, changed, mark, ownMark]}
    </div>
  );
});

export const priceTone = (price: number, previousClose: number | null): Direction =>
  previousClose === null || !(previousClose > 0) ? "flat" : direction(price - previousClose);

export function tradeBoxStart(rows: readonly LadderRow[], firstBidIndex = ROWS_ABOVE_BASE): number {
  let start = firstBidIndex;
  rows.forEach((row, index) => {
    if (index >= start && row.ask) start = index + 1;
  });
  return start;
}

const sameLevel = (a: BookLevel | null, b: BookLevel | null): boolean => a === b || (a !== null && b !== null && a.quantity === b.quantity && a.change === b.change);

const sameRow = (a: LadderRow, b: LadderRow): boolean =>
  a === b || (a.key === b.key && a.price === b.price && a.rate === b.rate && a.current === b.current && a.repeat === b.repeat && a.askRatio === b.askRatio && a.bidRatio === b.bidRatio && a.askUnreceived === b.askUnreceived && a.bidUnreceived === b.bidUnreceived && sameLevel(a.ask, b.ask) && sameLevel(a.bid, b.bid));

const sameProps = (a: object, b: object): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
};

const sameNode = (a: ReactNode, b: ReactNode): boolean =>
  Object.is(a, b) || (isValidElement(a) && isValidElement(b) && a.type === b.type && a.key === b.key && sameProps(a.props as object, b.props as object));

function Price({ row, previousClose, rateShown, markTitle, alerted, dayTag, limit, onPriceClick, onPriceMenu }: Pick<LineProps, "row" | "previousClose" | "rateShown" | "markTitle" | "alerted" | "dayTag" | "limit" | "onPriceClick" | "onPriceMenu">) {
  if (row.price === null) return <div className="mw-px" />;
  const price = row.price;
  const tone = priceTone(price, previousClose);
  const tagKind = dayTag === "" ? null : (dayTag.replace(RENEW_MARK, "") as DayTagKind);
  return (
    <div
      className={`mw-px ${TONE[tone]}`}
      data-limit={limit ?? undefined}
      data-clickable={onPriceClick ? "" : undefined}
      onClick={onPriceClick ? () => onPriceClick(price) : undefined}
      onContextMenu={onPriceMenu ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        onPriceMenu(price, event.currentTarget.getBoundingClientRect());
      } : undefined}
    >
      {markTitle !== null && <i className="mw-px-mark" data-private="omit" data-testid="ladder-mark" title={markTitle} />}
      {alerted && <i className="mw-px-bell" role="img" aria-label="걸어 둔 알림" data-testid="ladder-alert"><BellIcon size={10} /></i>}
      {tagKind !== null && (
        <i key={tagKind} className="mw-px-tag" data-kind={tagKind} data-renew={dayTag.endsWith(RENEW_MARK) ? "" : undefined} data-testid={`ladder-day-tag-${tagKind}`}>{DAY_TAG_TEXT[tagKind]}</i>
      )}
      <span className="mw-px-num">{formatPrice(row.price, false)}</span>
      {rateShown && row.rate !== null && <small>{formatUnsignedPercent(row.rate)}</small>}
    </div>
  );
}

interface LineProps {
  readonly row: LadderRow;
  readonly side: "ask" | "bid";
  readonly columns: string;
  readonly previousClose: number | null;
  readonly rateShown: boolean;
  readonly markTitle: string | null;
  readonly alerted: boolean;
  readonly dayTag: string;
  readonly limit: LimitSide | null;
  readonly expected: boolean;
  readonly left: ReactNode;
  readonly right: ReactNode;
  readonly own: number | null;
  readonly fillBuy: FillCell | null;
  readonly fillSell: FillCell | null;
  readonly fillNote: string | null;
  readonly fillZone: FillZone | null;
  readonly onRowPointerEnter?: (price: number) => void;
  readonly onRowPointerLeave?: (price: number) => void;
  readonly onPriceClick?: (price: number) => void;
  readonly onPriceMenu?: PriceMenuOpener;
}

const sameLine = (a: LineProps, b: LineProps): boolean =>
  sameRow(a.row, b.row) && a.side === b.side && a.columns === b.columns && a.previousClose === b.previousClose && a.rateShown === b.rateShown && a.markTitle === b.markTitle && a.alerted === b.alerted && a.dayTag === b.dayTag && a.limit === b.limit && a.expected === b.expected && a.own === b.own && sameFillCell(a.fillBuy, b.fillBuy) && sameFillCell(a.fillSell, b.fillSell) && a.fillNote === b.fillNote && a.fillZone === b.fillZone && a.onRowPointerEnter === b.onRowPointerEnter && a.onRowPointerLeave === b.onRowPointerLeave && a.onPriceClick === b.onPriceClick && a.onPriceMenu === b.onPriceMenu && sameNode(a.left, b.left) && sameNode(a.right, b.right);

function EmptyQuantity({ side, unreceived, own, mark }: { side: "ask" | "bid"; unreceived: boolean; own: number | null; mark: ReactNode }) {
  const ownMark = <OwnQuantity side={side} quantity={own} />;
  const dash = unreceived ? <span className="mw-qty-unreceived" aria-label="미수신">-</span> : null;
  return (
    <div className="mw-qty" data-side={side} data-unreceived={unreceived ? "" : undefined}>
      {side === "ask" ? (
        <>
          {ownMark}
          {mark}
          {dash}
        </>
      ) : (
        <>
          {dash}
          {mark}
          {ownMark}
        </>
      )}
    </div>
  );
}

const LadderLine = memo(function LadderLine({ row, side, columns, previousClose, rateShown, markTitle, alerted, dayTag, limit, expected, left, right, own, fillBuy, fillSell, fillNote, fillZone, onRowPointerEnter, onRowPointerLeave, onPriceClick, onPriceMenu }: LineProps) {
  const price = row.price;
  const linked = usePriceLinked(price);
  const markOf = (side: "buy" | "sell", cell: FillCell | null) => (price !== null && cell !== null ? <FillMark key="fill" side={side} price={price} quantity={cell.quantity} opacity={cell.opacity} note={fillNote} /> : null);
  return (
    <div
      className="mw-lr"
      data-side={side}
      data-price={price ?? undefined}
      data-current={row.current ? "" : undefined}
      data-expected={expected ? "" : undefined}
      data-linked={linked ? "" : undefined}
      data-empty={price === null ? "" : undefined}
      data-fill-sell={fillSell !== null ? "" : undefined}
      data-fill-buy={fillBuy !== null ? "" : undefined}
      data-fill-zone={fillZone ?? undefined}
      style={{ gridTemplateColumns: columns, ...(fillZone === "box" ? boxFillStyle(fillSell?.quantity ?? 0) : undefined) }}
      onPointerEnter={price !== null && onRowPointerEnter ? () => onRowPointerEnter(price) : undefined}
      onPointerLeave={price !== null && onRowPointerLeave ? () => onRowPointerLeave(price) : undefined}
    >
      {left}
      {row.ask
        ? <Quantity side="ask" quantity={row.ask.quantity} change={row.ask.change} ratio={row.askRatio} own={side === "ask" ? own : null} mark={markOf("sell", fillSell)} />
        : <EmptyQuantity side="ask" unreceived={row.askUnreceived} own={side === "ask" ? own : null} mark={markOf("sell", fillSell)} />}
      <Price row={row} previousClose={previousClose} rateShown={rateShown} markTitle={markTitle} alerted={alerted} dayTag={dayTag} limit={limit} onPriceClick={onPriceClick} onPriceMenu={onPriceMenu} />
      {row.bid
        ? <Quantity side="bid" quantity={row.bid.quantity} change={row.bid.change} ratio={row.bidRatio} own={side === "bid" ? own : null} mark={markOf("buy", fillBuy)} />
        : <EmptyQuantity side="bid" unreceived={row.bidUnreceived} own={side === "bid" ? own : null} mark={markOf("buy", fillBuy)} />}
      {right}
    </div>
  );
}, sameLine);

export const ladderColumns = (hasLeft: boolean, hasRight: boolean): string =>
  `${hasLeft ? "var(--od-cell-w, 64px) " : ""}minmax(0, 1fr) var(--mw-price-col, calc(84px + 48px)) minmax(0, 1fr)${hasRight ? " var(--od-cell-w, 64px)" : ""}`;

export function PriceLadder({ rows, previousClose, slots, rowSlots, mark, dayPrices = null, limits = null, expectedPrice = null, firstBidIndex = ROWS_ABOVE_BASE, rateShown = true, fills = null, onRowPointerEnter, onRowPointerLeave, onPriceClick, onPriceMenu, alertPrices = NO_ALERTS, ownOrders = null }: Props) {
  const columns = ladderColumns(slots?.left !== undefined, slots?.right !== undefined);
  const priceLinkSource = usePriceLinkSource();
  const boxStart = tradeBoxStart(rows, firstBidIndex);
  const boxRows = rows.length - boxStart;
  const cardRows = infoCardRows(rows);
  const renewed = useRenewedDayTags(dayPrices);
  const currentIndex = rows.findIndex((row) => row.current);
  const currentPrice = rows[currentIndex]?.price ?? null;
  const limit = limitOfPrice(currentPrice, limits);
  const currentTone: Direction = limit ?? (currentPrice === null ? "flat" : priceTone(currentPrice, previousClose));
  const repeated = fills === null ? null : repeatedPrices(rows);
  const lineFills = fills === null ? null : rows.map((row) => ({ buy: fillAt(fills, "buy", row, repeated), sell: fillAt(fills, "sell", row, repeated) }));
  const boxSells = lineFills === null ? NO_FILL_SELLS : lineFills.slice(boxStart).map((line) => line.sell?.quantity ?? 0);
  const cardLines = rowSlots?.infoCard ? Math.min(cardRows, rowSlots.infoLineCount ?? cardRows) : 0;
  const cardWidths = lineFills === null ? null : fillMarkWidths(lineFills.slice(0, cardLines).map((line) => line.buy?.quantity ?? 0));
  const zoneOf = (index: number): FillZone | null => (lineFills === null ? null : rowSlots?.bottomLeft && index >= boxStart ? "box" : index < cardLines ? "card" : null);
  const gutterStyle = cardWidths === null ? undefined : cardWidthStyle(cardWidths);
  const fillNote = fills?.note ?? null;
  const previousIndex = useRef(currentIndex);
  const jumped = previousIndex.current < 0 || currentIndex < 0 || Math.abs(currentIndex - previousIndex.current) >= 2;
  useEffect(() => {
    previousIndex.current = currentIndex;
  }, [currentIndex]);
  return (
    <div className="mw-ladder" data-testid="price-ladder" data-long-price={hasLongPrice(rows, previousClose) ? "" : undefined} style={gutterStyle} {...priceLinkSource}>
      {rows.map((row, index) => (
        <LadderLine key={row.key} row={row} side={index < firstBidIndex ? "ask" : "bid"} columns={columns} previousClose={previousClose} rateShown={rateShown}
          markTitle={mark !== undefined && mark.price === row.price && row.price !== null && !row.repeat ? mark.label : null}
          alerted={row.price !== null && !row.repeat && alertPrices.has(row.price)}
          dayTag={dayTagKey(row.price, row.repeat, dayPrices, renewed)}
          limit={row.current ? limit : null}
          expected={expectedPrice !== null && row.price === expectedPrice && !row.repeat} left={slots?.left?.(row)} right={slots?.right?.(row)}
          own={row.price === null ? null : ownOrders?.[index < firstBidIndex ? "sell" : "buy"].get(row.price) ?? null}
          fillBuy={lineFills?.[index]?.buy ?? null} fillSell={lineFills?.[index]?.sell ?? null} fillNote={fillNote} fillZone={zoneOf(index)}
          onRowPointerEnter={onRowPointerEnter} onRowPointerLeave={onRowPointerLeave} onPriceClick={onPriceClick} onPriceMenu={onPriceMenu} />
      ))}
      {currentIndex >= 0 && (
        <div className="mw-current-layer" data-testid="ladder-current-box" data-tone={currentTone} data-jump={jumped ? "" : undefined} style={{ ["--current-index" as string]: currentIndex, gridTemplateColumns: columns }}>
          <div className="mw-current-box" style={{ gridColumn: slots?.left ? 3 : 2 }} />
        </div>
      )}
      {cardRows > 0 && rowSlots?.infoCard && (
        <div className="mw-info-layer" data-testid="ladder-info-layer" style={{ gridTemplateColumns: columns, top: "var(--s1)", height: `calc(${cardRows} * var(--mw-row-h, 24px))` }}>
          <div className="mw-info-cell" data-fill-gutter={cardWidths === null ? undefined : ""} style={{ gridColumn: slots?.left ? 4 : 3 }}>{rowSlots.infoCard(cardRows)}</div>
        </div>
      )}
      {boxRows > 0 && rowSlots?.bottomLeft && (
        <div className="mw-box-layer" data-testid="ladder-box-layer" style={{ gridTemplateColumns: columns, top: `calc(var(--s1) + ${boxStart} * var(--mw-row-h, 24px))`, height: `calc(${boxRows} * var(--mw-row-h, 24px))` }}>
          <div className="mw-box" style={slots?.left ? { gridColumn: 2 } : undefined}>{rowSlots.bottomLeft(boxRows, boxSells)}</div>
        </div>
      )}
    </div>
  );
}
