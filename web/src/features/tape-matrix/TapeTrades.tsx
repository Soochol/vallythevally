import { memo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { TradeRow } from "../../feed/tradeTape";
import { activeThresholdWon, isTradeHighlighted } from "../../layout/windows/tradeHighlight";
import { useTradeHighlight } from "../../stores/ui";
import { formatQuantity, formatStrength } from "../market-window/format";
import { tradeRowsOf } from "../market-window/recentTrades";
import { useTradeTape } from "../trades/useTradeTape";
import { TAPE_DEPTH } from "./tapeGridLayout";
import { priceToneClass } from "./priceToneClass";

const SHOWN_TRADES = TAPE_DEPTH - 1;

interface TapeTradesProps {
  readonly index: number;
  readonly symbol: SymbolCode;
  readonly venue: Venue;
  readonly active: boolean;
  readonly prevClose: number | null;
}

interface TapeTradeProps {
  readonly row: TradeRow;
  readonly prevClose: number | null;
  readonly thresholdWon: number | null;
}

const TapeTrade = memo(function TapeTrade({ row, prevClose, thresholdWon }: TapeTradeProps) {
  return (
    <div className="tm-trade" data-side={row.side} data-hl={isTradeHighlighted(row, thresholdWon) ? "" : undefined}>
      <span className={`tm-trade-price ${priceToneClass(row.price, prevClose)}`}>{formatQuantity(row.price)}</span>
      <span className="tm-trade-qty">{formatQuantity(row.quantity)}</span>
    </div>
  );
});

function StrengthFigure({ strength }: { readonly strength: number | null }) {
  const [whole, fraction] = formatStrength(strength).replace("%", "").split(".");
  return <b>{whole}{fraction !== undefined && <span className="tm-strength-fraction">.{fraction}</span>}{strength !== null && "%"}</b>;
}

export const TapeTrades = memo(function TapeTrades({ index, symbol, venue, active, prevClose }: TapeTradesProps) {
  const { state, view } = useTradeTape(symbol, venue, { active });
  const thresholdWon = activeThresholdWon(useTradeHighlight());
  return (
    <div className="tm-trades" data-testid={`tape-trades-${index}`}>
      <div className="tm-strength">
        <span className="tm-strength-name">체결강도</span>
        <StrengthFigure strength={state.strength} />
      </div>
      {tradeRowsOf(view).slice(0, SHOWN_TRADES).map((row) => <TapeTrade key={row.key} row={row} prevClose={prevClose} thresholdWon={thresholdWon} />)}
    </div>
  );
});
