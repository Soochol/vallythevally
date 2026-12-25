import { type WheelEvent, useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { WINDOW_KINDS, type WindowId } from "../../layout/kinds";
import { direction, formatDecimal, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { linkLabel, useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { useVenue } from "../../stores/ui";
import { useWatchQuote } from "../../stores/watchQuote";
import { DIRECTION_TEXT } from "../list/listRow";
import { formatQuantity, withSign } from "../market-window/format";
import { useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useQuotesOf } from "../price-alerts/currentPrice";
import { eokFromMillionWon, formatEokAmount } from "../program/program";
import { useProgramTape } from "../program/useProgramTape";
import { useTradeTape } from "../trades/useTradeTape";
import { untuckWindow } from "./manage";
import { closePeek, openPeek, useTuckPeek } from "./tuckPeek";
import { useDocumentVisible } from "./windowVisibility";

const BALANCED_STRENGTH = 100;

function PriceValue({ code }: { code: SymbolCode }) {
  useQuotesOf([code]);
  const quote = tradedQuoteOf(useWatchQuote(code));
  if (!quote) return null;
  return <span className={DIRECTION_TEXT[direction(quote.change)]}>{formatPrice(quote.price, isIndexCode(code))} {formatPercent(quote.changeRate)}</span>;
}

function StrengthValue({ code }: { code: SymbolCode }) {
  const venue = useVenue();
  const { state } = useTradeTape(code, venue, { active: useDocumentVisible() });
  if (state.strength === null) return null;
  return <span className={state.strength >= BALANCED_STRENGTH ? "text-up" : "text-down"}>{formatDecimal(state.strength)}%</span>;
}

function ProgramValue({ code, unit }: { code: SymbolCode; unit: "qty" | "amount" }) {
  const { latest } = useProgramTape(code, { active: useDocumentVisible() });
  if (!latest) return null;
  const net = unit === "amount" ? eokFromMillionWon(latest.netAmountMillionWon) : latest.netQty;
  const figure = unit === "amount" ? formatEokAmount(Math.abs(net)) : `${formatQuantity(Math.abs(net))}주`;
  return <span className={DIRECTION_TEXT[direction(net)]}>{withSign(net, figure)}</span>;
}

function SymbolValue({ window }: { window: WindowState }) {
  const code = useLinkedSymbol(window.id);
  if (code === null) return null;
  if (window.kind === "trades" && !isIndexCode(code)) return <StrengthValue code={code} />;
  if (window.kind === "program" && !isIndexCode(code)) return <ProgramValue code={code} unit={window.unit ?? "qty"} />;
  return <PriceValue code={code} />;
}

function TuckedTag({ window }: { window: WindowState }) {
  const tag = useRef<HTMLButtonElement>(null);
  const name = useLayoutStore((s) => windowName(s.layout.windows, window));
  const raised = useTuckPeek((s) => s.window === window.id);
  const raise = () => openPeek(window.id, tag.current!.getBoundingClientRect().left);
  useEffect(() => () => {
    if (useTuckPeek.getState().window === window.id) closePeek();
  }, [window.id]);
  return (
    <button
      ref={tag}
      type="button"
      className="tucked-tag"
      data-tucked-tag={window.id}
      aria-expanded={raised}
      onPointerEnter={(event) => { if (event.buttons === 0) raise(); }}
      onFocus={(event) => { if (event.target.matches(":focus-visible")) raise(); }}
      onClick={() => {
        closePeek();
        untuckWindow(window.id);
      }}
    >
      {window.link !== null && <span className="link-dot" data-link={window.link}>{linkLabel(window.link)}</span>}
      <span>{name}</span>
      {WINDOW_KINDS[window.kind].link === "follows" && <span className="tucked-value" data-tucked-value=""><SymbolValue window={window} /></span>}
    </button>
  );
}

const scrollAcross = (event: WheelEvent<HTMLDivElement>) => {
  if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
};

export function TuckedTags() {
  const tucked = useLayoutStore((s) => s.layout.placement.tucked);
  const windows = useLayoutStore((s) => s.layout.windows);
  const shown = (tucked ?? []).flatMap(({ window }: { window: WindowId }) => windows.find(({ id }) => id === window) ?? []);
  if (shown.length === 0) return null;
  return (
    <div role="group" aria-label="넣어 둔 창" className="tucked-tags" onWheel={scrollAcross}>
      {shown.map((window) => <TuckedTag key={window.id} window={window} />)}
    </div>
  );
}
