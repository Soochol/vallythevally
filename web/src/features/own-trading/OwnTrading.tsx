import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { axisTextStart } from "../../chart/axisFormat";
import { type AlertLevelsHandle, alertLevelsExtension, type AlertLevelsPlace } from "../../chart/alertLevels";
import type { ChartController } from "../../chart/ChartController";
import { FillMarkSource, fillMarksExtension, type TradeMarkSet } from "../../chart/fillMarks";
import type { PriceLineSettings } from "../../chart/priceLine";
import { placeTradeMarks } from "../../chart/tradeMarks";
import { FILL_CLOCK_NOTE, fillClockOf } from "../../journal/replayFills";
import type { WindowId } from "../../layout/kinds";
import { lineCssColor } from "../../lib/colors";
import { formatPercent, formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import { formatBarTime } from "../../lib/time";
import { createValueStore, useStoreValue } from "../../lib/valueStore";
import { setAxisNote, useAxisNotes } from "../../stores/axisNotes";
import { isUnseen, isWaiting, usePriceAlertsStore } from "../../stores/priceAlerts";
import { atLivePrice, holdingOf, holdingsForFunding, profitTone } from "../order/holdingSummary";
import { useAccountBalance } from "../order/useAccountBalance";
import { useOrderFunding } from "../order/useOrderData";
import { useReadableOrderAccount } from "../order/useReadableOrderAccount";
import { useCurrentPrice } from "../price-alerts/currentPrice";
import { AXIS_TAG_PX, axisTags } from "../price-order/axisTags";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { TipDrop } from "../overlay/TipDrop";
import { pointRect } from "../overlay/tipPlace";
import { useOwnTrades } from "./useOwnTrades";
import "./ownTrading.css";

const NO_PLACE: AlertLevelsPlace = { tops: new Map(), paneHeight: 0 };
const LAST_TAG_PX = 20;
const ALERT_TAG_PX = 24;
const LINE_REACH_PX = 5;
const AXIS_FONT_PX = 12;
const PRICE_X = axisTextStart(AXIS_FONT_PX);

interface Props {
  readonly cellId: WindowId;
  readonly ctl: RefObject<ChartController | null>;
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly averageLine: PriceLineSettings;
  readonly showTrades: boolean;
  readonly axisWidth: number;
}

interface Pointer {
  readonly clientX: number;
  readonly clientY: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

const tipSpot = ({ clientX, clientY }: Pointer) => ({ anchor: () => pointRect(clientX, clientY), placement: "pointer", follows: true, role: "status", testId: "own-trading-tip" } as const);

const shares = (quantity: number): string => `${quantity.toLocaleString("ko-KR")}주`;

export function OwnTrading({ cellId, ctl, symbol, period, averageLine, showTrades, axisWidth }: Props) {
  const account = useReadableOrderAccount(true);
  const accountRef = account?.ref ?? null;
  const funding = useOrderFunding(accountRef);
  const balance = useAccountBalance(accountRef, accountRef !== null && averageLine.on, funding, false);
  const last = useCurrentPrice(symbol);
  const holding = averageLine.on && accountRef !== null ? atLivePrice(holdingOf(holdingsForFunding(balance.data, funding), symbol), last) : null;
  const trades = useOwnTrades(symbol, showTrades ? accountRef : null);
  const note = account === null ? null : FILL_CLOCK_NOTE[fillClockOf(account.broker)];

  const root = useRef<HTMLDivElement>(null);
  const [pointer, setPointer] = useState<Pointer | null>(null);
  const [hovered, setHovered] = useState<Bar | null>(null);
  useEffect(() => {
    const section = root.current?.parentElement;
    if (!section) return;
    const move = (event: PointerEvent) => {
      const box = section.getBoundingClientRect();
      setPointer(event.buttons === 0 ? { clientX: event.clientX, clientY: event.clientY, x: event.clientX - box.left, y: event.clientY - box.top, width: box.width } : null);
    };
    const leave = () => setPointer(null);
    section.addEventListener("pointermove", move, { passive: true });
    section.addEventListener("pointerleave", leave);
    return () => {
      section.removeEventListener("pointermove", move);
      section.removeEventListener("pointerleave", leave);
    };
  }, []);
  useEffect(() => ctl.current?.subscribeHoverBar((hover) => setHovered(hover?.bar ?? null)), [ctl]);

  const source = useRef<FillMarkSource<TradeMarkSet> | null>(null);
  source.current ??= new FillMarkSource<TradeMarkSet>();
  const marked = trades.length > 0;
  useEffect(() => source.current?.set(marked ? { trades, note } : null), [trades, marked, note]);
  useEffect(() => (marked ? ctl.current?.attach(fillMarksExtension(source.current!)) : undefined), [ctl, marked]);

  const hoveredMarks = useMemo(() => (hovered === null ? [] : placeTradeMarks([hovered], period, trades)), [hovered, period, trades]);
  const average = holding?.averagePrice ?? null;
  const averageTop = useAverageTop(ctl, cellId, symbol, average, last);
  const onLine = pointer !== null && averageTop !== null && pointer.x < pointer.width - axisWidth && Math.abs(pointer.y - averageTop.line) <= LINE_REACH_PX;
  const underCrosshair = pointer !== null && averageTop !== null && Math.abs(pointer.y - averageTop.tag) < AXIS_TAG_PX;
  const lineColor = lineCssColor(averageLine.color);

  return (
    <div ref={root} className="own-trading phone:hidden" data-private="omit" data-trades={marked ? trades.length : undefined}>
      {average !== null && averageTop !== null && (
        <>
          <i className="own-average-line" data-testid="own-average-line" data-price={average} style={{ top: averageTop.line, right: axisWidth, borderTop: `${averageLine.width}px ${averageLine.dash} ${lineColor}` }} />
          {!underCrosshair && <span className="own-average-price num" data-testid="own-average-price" style={{ top: averageTop.tag, width: axisWidth, paddingLeft: PRICE_X, color: lineColor }}>{formatPrice(Math.round(average), false)}</span>}
        </>
      )}
      {pointer !== null && hoveredMarks.length > 0 && hovered !== null && (
        <TipDrop {...tipSpot(pointer)} contentKey={`trades-${hovered.t}`}>
          <TipTitle>{formatBarTime(hovered.t, period)}</TipTitle>
          {hoveredMarks.map(({ side, quantity, amount }) => (
            <TipRow key={side} name={SIDE_LABEL[side]} tone={side === "buy" ? "up" : "down"}>{shares(quantity)} · {formatPrice(Math.round(amount / quantity), false)}원</TipRow>
          ))}
        </TipDrop>
      )}
      {pointer !== null && hoveredMarks.length === 0 && onLine && holding !== null && (
        <TipDrop {...tipSpot(pointer)} contentKey="average">
          <TipTitle>내 평단 {formatPrice(Math.round(holding.averagePrice), false)}원</TipTitle>
          <TipRow name="수량">{shares(holding.quantity)}</TipRow>
          {holding.profitRateCenti !== null && <TipRow name="수익률" tone={profitTone(holding.profitRateCenti)}>{formatPercent(holding.profitRateCenti / 100)}</TipRow>}
        </TipDrop>
      )}
    </div>
  );
}

function useAverageTop(ctl: RefObject<ChartController | null>, cellId: WindowId, symbol: SymbolCode, average: number | null, last: number | null): { readonly line: number; readonly tag: number } | null {
  const [places] = useState(() => createValueStore(NO_PLACE));
  const place = useStoreValue(places, (value) => value);
  const handle = useRef<AlertLevelsHandle | null>(null);
  const { countdown } = useAxisNotes(cellId);
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const alertPrices = alerts.filter((alert) => alert.code === symbol && (isWaiting(alert) || isUnseen(alert))).map((alert) => alert.price);
  const shown = average !== null;
  const prices = shown ? [average, ...(last === null ? [] : [last]), ...alertPrices].join() : "";

  useEffect(() => {
    if (!shown) return;
    const detach = ctl.current?.attach(alertLevelsExtension(places.set, (ready) => { handle.current = ready; }));
    return () => {
      handle.current?.coverAxis([]);
      handle.current = null;
      detach?.();
    };
  }, [ctl, places, symbol, shown]);
  useEffect(() => {
    handle.current?.show(prices === "" ? [] : prices.split(",").map(Number));
  }, [prices, symbol]);

  const topOf = (price: number): number | null => {
    const top = place.tops.get(price) ?? null;
    return top === null || top < 0 || top > place.paneHeight ? null : top;
  };
  const line = average === null ? null : topOf(average);
  const lastTop = last === null ? null : topOf(last);
  const tag = line === null ? null : axisTags([{ id: "average", side: "buy", y: line }], {
    height: place.paneHeight,
    last: lastTop === null ? null : { y: lastTop, height: LAST_TAG_PX },
    others: [...alertPrices.flatMap((price) => { const y = topOf(price); return y === null ? [] : [{ y, height: ALERT_TAG_PX }]; }), ...(countdown ? [countdown] : [])],
  })[0]?.y ?? line;

  useEffect(() => {
    handle.current?.coverAxis(tag === null ? [] : [tag]);
    setAxisNote(cellId, "average", tag === null ? null : { y: tag, height: AXIS_TAG_PX });
  }, [cellId, tag]);
  useEffect(() => () => setAxisNote(cellId, "average", null), [cellId]);

  return line === null || tag === null ? null : { line, tag };
}
