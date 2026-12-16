import { type CSSProperties, isValidElement, memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { PULSE_MS } from "../../lib/motion";
import { formatQuantity, withSign } from "./format";
import type { LadderBounds } from "./ladderMarket";
import { type BookLevel, type LadderRow, type LimitKind, limitRowsOf, repeatedPrices, ROWS_ABOVE_BASE } from "./ladder";
import { markRapidSlide, replayChangeFade, replayGlow } from "./flash";
import { infoCardRows } from "./quoteInfo";
import { FillMark } from "../replay-fills/FillMark";
import { type FillMarkWidths, fillMarkWidths, fillQuantityAt, type LadderFills } from "../replay-fills/rowFills";

type FillZone = "box" | "card";

const zoneWidthStyle = (box: FillMarkWidths | null, card: FillMarkWidths | null) =>
  ({ "--fill-box-full": box?.full, "--fill-box-short": box?.short, "--fill-card-full": card?.full, "--fill-card-short": card?.short }) as CSSProperties;

export interface LadderSlots {
  readonly left?: (row: LadderRow) => ReactNode;
  readonly right?: (row: LadderRow) => ReactNode;
}

export interface LadderRowSlots {
  readonly infoCard?: (rowCount: number) => ReactNode;
  readonly infoLineCount?: number;
  readonly bottomLeft?: (rowCount: number) => ReactNode;
}

export interface LadderMark {
  readonly price: number | null;
  readonly label: string;
}

export interface DayPrices {
  readonly open: number | null;
  readonly high: number | null;
  readonly low: number | null;
}

type DayTagKind = "open" | "high" | "low";

const DAY_TAG_META: Readonly<Record<DayTagKind, { readonly short: string; readonly label: string }>> = {
  open: { short: "시", label: "시가" },
  high: { short: "고", label: "고가" },
  low: { short: "저", label: "저가" },
};

const DAY_TAG_ORDER: readonly DayTagKind[] = ["open", "high", "low"];

const RENEW_MARK = "*";

function dayTagKey(price: number | null, repeat: boolean, dayPrices: DayPrices | null | undefined, renewed: ReadonlySet<DayTagKind>): string {
  if (price === null || repeat || !dayPrices) return "";
  let key = "";
  for (const kind of DAY_TAG_ORDER) {
    if (dayPrices[kind] !== price) continue;
    const tag = renewed.has(kind) ? `${kind}${RENEW_MARK}` : kind;
    key = key === "" ? tag : `${key},${tag}`;
  }
  return key;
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

export function limitSideOf(rows: readonly LadderRow[], limits: LadderBounds | null): LimitSide | null {
  const price = rows.find((row) => row.current)?.price;
  if (price === null || price === undefined || limits === null) return null;
  if (price === limits.upper) return "up";
  if (price === limits.lower) return "down";
  return null;
}

interface Props {
  readonly rows: readonly LadderRow[];
  readonly previousClose: number | null;
  readonly slots?: LadderSlots;
  readonly rowSlots?: LadderRowSlots;
  readonly mark?: LadderMark;
  readonly dayPrices?: DayPrices | null;
  readonly limits?: LadderBounds | null;
  readonly limitRows?: boolean;
  readonly limitRowBounds?: LadderBounds | null;
  readonly expectedPrice?: number | null;
  readonly firstBidIndex?: number;
  readonly rateShown?: boolean;
  readonly fills?: LadderFills | null;
  readonly onRowPointerEnter?: (price: number) => void;
  readonly onRowPointerLeave?: (price: number) => void;
}

const TONE = { up: "mw-up", down: "mw-down", flat: "" } as const;

type Flash = "up" | "down";

const flashOf = (change: number): Flash | undefined => (change === 0 ? undefined : change > 0 ? "up" : "down");

const Quantity = memo(function Quantity({ side, quantity, change, ratio, mark }: { side: "ask" | "bid"; quantity: number; change: number; ratio: number; mark: ReactNode }) {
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
  return (
    <div className="mw-qty" data-side={side}>
      <i ref={bar} className="mw-qty-bar" style={{ transform: `scaleX(${ratio})` }}>
        {flash && <b ref={glow} className="mw-qty-glow" data-flash={flash} />}
      </i>
      {side === "ask" ? [mark, changed, value] : [value, changed, mark]}
    </div>
  );
});

export const priceTone = (price: number, previousClose: number | null): "up" | "down" | "flat" =>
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
  a === b || (a.key === b.key && a.price === b.price && a.rate === b.rate && a.current === b.current && a.repeat === b.repeat && a.askRatio === b.askRatio && a.bidRatio === b.bidRatio && sameLevel(a.ask, b.ask) && sameLevel(a.bid, b.bid));

const sameProps = (a: object, b: object): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
};

const sameNode = (a: ReactNode, b: ReactNode): boolean =>
  Object.is(a, b) || (isValidElement(a) && isValidElement(b) && a.type === b.type && a.key === b.key && sameProps(a.props as object, b.props as object));

function Price({ row, previousClose, rateShown, markTitle, dayTags, limit, fixedLimit }: { row: LadderRow; previousClose: number | null; rateShown: boolean; markTitle: string | null; dayTags: string; limit: LimitSide | null; fixedLimit: boolean }) {
  if (row.price === null) return <div className="mw-px" />;
  const tone = priceTone(row.price, previousClose);
  const tags = dayTags === "" ? [] : dayTags.split(",").map((tag) => ({ kind: tag.replace(RENEW_MARK, "") as DayTagKind, renewed: tag.endsWith(RENEW_MARK) }));
  const hasTags = tags.length > 0 || limit !== null;
  return (
    <div className={`mw-px ${TONE[tone]}`} data-limit={fixedLimit ? undefined : limit ?? undefined}>
      {hasTags && (
        <span className="mw-px-tags" data-testid={fixedLimit ? undefined : "ladder-day-tags"} title={tags.map(({ kind }) => DAY_TAG_META[kind].label).join(" · ")}>
          {limit !== null && <i className="mw-px-limit" data-side={limit} data-testid={fixedLimit ? "limit-row-tag" : "ladder-limit"}>{limit === "up" ? "상한" : "하한"}</i>}
          {tags.map(({ kind, renewed }) => (
            <i key={kind} className="mw-px-tag" data-kind={kind} data-renew={renewed ? "" : undefined} data-testid={`ladder-day-tag-${kind}`}>{DAY_TAG_META[kind].short}</i>
          ))}
        </span>
      )}
      <span className="mw-px-num">
        {markTitle !== null && <i className="mw-px-mark" data-testid="ladder-mark" title={markTitle} />}
        {formatPrice(row.price, false)}
      </span>
      {rateShown && row.rate !== null && <small>{formatPercent(row.rate)}</small>}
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
  readonly dayTags: string;
  readonly limit: LimitSide | null;
  readonly limitKind: LimitKind | null;
  readonly expected: boolean;
  readonly left: ReactNode;
  readonly right: ReactNode;
  readonly fillBuy: number;
  readonly fillSell: number;
  readonly fillNote: string | null;
  readonly fillZone: FillZone | null;
  readonly onRowPointerEnter?: (price: number) => void;
  readonly onRowPointerLeave?: (price: number) => void;
}

const sameLine = (a: LineProps, b: LineProps): boolean =>
  sameRow(a.row, b.row) && a.side === b.side && a.columns === b.columns && a.previousClose === b.previousClose && a.rateShown === b.rateShown && a.markTitle === b.markTitle && a.dayTags === b.dayTags && a.limit === b.limit && a.limitKind === b.limitKind && a.expected === b.expected && a.fillBuy === b.fillBuy && a.fillSell === b.fillSell && a.fillNote === b.fillNote && a.fillZone === b.fillZone && a.onRowPointerEnter === b.onRowPointerEnter && a.onRowPointerLeave === b.onRowPointerLeave && sameNode(a.left, b.left) && sameNode(a.right, b.right);

const LadderLine = memo(function LadderLine({ row, side, columns, previousClose, rateShown, markTitle, dayTags, limit, limitKind, expected, left, right, fillBuy, fillSell, fillNote, fillZone, onRowPointerEnter, onRowPointerLeave }: LineProps) {
  const price = row.price;
  const markOf = (side: "buy" | "sell", quantity: number) => (price !== null && quantity > 0 ? <FillMark key="fill" side={side} price={price} quantity={quantity} note={fillNote} /> : null);
  return (
    <div
      className={limitKind === null ? "mw-lr" : "mw-limit"}
      data-limit-row={limitKind ?? undefined}
      data-side={side}
      data-price={price ?? undefined}
      data-current={row.current ? "" : undefined}
      data-expected={expected ? "" : undefined}
      data-empty={price === null ? "" : undefined}
      data-fill-sell={fillSell > 0 ? "" : undefined}
      data-fill-buy={fillBuy > 0 ? "" : undefined}
      data-fill-zone={fillZone ?? undefined}
      style={{ gridTemplateColumns: columns }}
      onPointerEnter={price !== null && onRowPointerEnter ? () => onRowPointerEnter(price) : undefined}
      onPointerLeave={price !== null && onRowPointerLeave ? () => onRowPointerLeave(price) : undefined}
    >
      {left}
      {row.ask ? <Quantity side="ask" quantity={row.ask.quantity} change={row.ask.change} ratio={row.askRatio} mark={markOf("sell", fillSell)} /> : <div className="mw-qty" data-side="ask">{markOf("sell", fillSell)}</div>}
      <Price row={row} previousClose={previousClose} rateShown={rateShown} markTitle={markTitle} dayTags={dayTags} limit={limit} fixedLimit={limitKind !== null} />
      {row.bid ? <Quantity side="bid" quantity={row.bid.quantity} change={row.bid.change} ratio={row.bidRatio} mark={markOf("buy", fillBuy)} /> : <div className="mw-qty" data-side="bid">{markOf("buy", fillBuy)}</div>}
      {right}
    </div>
  );
}, sameLine);

export const ladderColumns = (hasLeft: boolean, hasRight: boolean): string =>
  `${hasLeft ? "var(--od-cell-w, 64px) " : ""}minmax(0, 1fr) var(--mw-price-col, calc(84px + 48px)) minmax(0, 1fr)${hasRight ? " var(--od-cell-w, 64px)" : ""}`;

export function PriceLadder({ rows, previousClose, slots, rowSlots, mark, dayPrices = null, limits = null, limitRows = false, limitRowBounds = null, expectedPrice = null, firstBidIndex = ROWS_ABOVE_BASE, rateShown = true, fills = null, onRowPointerEnter, onRowPointerLeave }: Props) {
  const columns = ladderColumns(slots?.left !== undefined, slots?.right !== undefined);
  const boxStart = tradeBoxStart(rows, firstBidIndex);
  const boxRows = rows.length - boxStart;
  const cardRows = infoCardRows(rows);
  const renewed = useRenewedDayTags(dayPrices);
  const limit = limitSideOf(rows, limits);
  const fixed = limitRows ? limitRowsOf(rows, limitRowBounds, previousClose) : null;
  const repeated = fills === null ? null : repeatedPrices(rows);
  const lineFills = fills === null ? null : rows.map((row) => ({ buy: fillQuantityAt(fills, "buy", row, repeated), sell: fillQuantityAt(fills, "sell", row, repeated) }));
  const boxWidths = lineFills === null || !rowSlots?.bottomLeft ? null : fillMarkWidths(lineFills.slice(boxStart).map((line) => line.sell));
  const cardLines = rowSlots?.infoCard ? Math.min(cardRows, rowSlots.infoLineCount ?? cardRows) : 0;
  const cardWidths = lineFills === null ? null : fillMarkWidths(lineFills.slice(0, cardLines).map((line) => line.buy));
  const zoneOf = (index: number): FillZone | null => (lineFills === null ? null : rowSlots?.bottomLeft && index >= boxStart ? "box" : index < cardLines ? "card" : null);
  const gutterStyle = boxWidths === null && cardWidths === null ? undefined : zoneWidthStyle(boxWidths, cardWidths);
  const fillNote = fills?.note ?? null;
  const fixedLine = (kind: LimitKind, row: LadderRow) => (
    <LadderLine key={row.key} row={row} side={kind === "upper" ? "ask" : "bid"} columns={columns} previousClose={previousClose} rateShown={rateShown} markTitle={null} dayTags=""
      limit={kind === "upper" ? "up" : "down"} limitKind={kind} expected={false} left={slots?.left?.(row)} right={slots?.right?.(row)}
      fillBuy={fillQuantityAt(fills, "buy", row, repeated)} fillSell={fillQuantityAt(fills, "sell", row, repeated)} fillNote={fillNote} fillZone={null}
      onRowPointerEnter={onRowPointerEnter} onRowPointerLeave={onRowPointerLeave} />
  );
  const currentIndex = rows.findIndex((row) => row.current);
  const previousIndex = useRef(currentIndex);
  const jumped = previousIndex.current < 0 || currentIndex < 0 || Math.abs(currentIndex - previousIndex.current) >= 2;
  useEffect(() => {
    previousIndex.current = currentIndex;
  }, [currentIndex]);
  return (
    <div className="mw-ladder" data-testid="price-ladder" data-limit-rows={fixed === null ? undefined : ""} style={gutterStyle}>
      {fixed !== null && fixedLine("upper", fixed.upper)}
      {rows.map((row, index) => (
        <LadderLine key={row.key} row={row} side={index < firstBidIndex ? "ask" : "bid"} columns={columns} previousClose={previousClose} rateShown={rateShown}
          markTitle={mark !== undefined && mark.price === row.price && row.price !== null && !row.repeat ? mark.label : null}
          dayTags={dayTagKey(row.price, row.repeat, dayPrices, renewed)}
          limit={row.current ? limit : null} limitKind={null}
          expected={expectedPrice !== null && row.price === expectedPrice && !row.repeat} left={slots?.left?.(row)} right={slots?.right?.(row)}
          fillBuy={lineFills?.[index]?.buy ?? 0} fillSell={lineFills?.[index]?.sell ?? 0} fillNote={fillNote} fillZone={zoneOf(index)}
          onRowPointerEnter={onRowPointerEnter} onRowPointerLeave={onRowPointerLeave} />
      ))}
      {fixed !== null && fixedLine("lower", fixed.lower)}
      {currentIndex >= 0 && (
        <div className="mw-current-layer" data-testid="ladder-current-box" data-jump={jumped ? "" : undefined} data-limit={limit ?? undefined} style={{ ["--current-index" as string]: currentIndex, gridTemplateColumns: columns }}>
          <div className="mw-current-box" style={{ gridColumn: slots?.left ? 3 : 2 }} />
        </div>
      )}
      {cardRows > 0 && rowSlots?.infoCard && (
        <div className="mw-info-layer" data-testid="ladder-info-layer" style={{ gridTemplateColumns: columns, top: "calc(var(--s1) + var(--mw-lead-h, 0px))", height: `calc(${cardRows} * var(--mw-row-h, 24px))` }}>
          <div className="mw-info-cell" data-fill-gutter={cardWidths === null ? undefined : ""} style={{ gridColumn: slots?.left ? 4 : 3 }}>{rowSlots.infoCard(cardRows)}</div>
        </div>
      )}
      {boxRows > 0 && rowSlots?.bottomLeft && (
        <div className="mw-box-layer" data-testid="ladder-box-layer" style={{ gridTemplateColumns: columns, top: `calc(var(--s1) + var(--mw-lead-h, 0px) + ${boxStart} * var(--mw-row-h, 24px))`, height: `calc(${boxRows} * var(--mw-row-h, 24px))` }}>
          <div className="mw-box" data-fill-gutter={boxWidths === null ? undefined : ""} style={slots?.left ? { gridColumn: 2 } : undefined}>{rowSlots.bottomLeft(boxRows)}</div>
        </div>
      )}
    </div>
  );
}
