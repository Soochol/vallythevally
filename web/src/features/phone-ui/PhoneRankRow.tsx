import type { ButtonHTMLAttributes } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type SavedPrice, shownPriceOf } from "../../lib/expectedQuote";
import { direction as directionOf, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { ExpectedMark } from "./PhoneStockRow";
import type { PhoneDirection } from "./types";
import "./phoneUi.css";

export interface RankFigure {
  readonly text: string;
  readonly direction: PhoneDirection | null;
}

export interface PhoneRankRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  readonly rank: number;
  readonly code: SymbolCode;
  readonly name: string;
  readonly figure: RankFigure | "changeRate" | null;
  readonly quote?: Quote | null;
  readonly saved?: SavedPrice;
}

export function PhoneRankRow({ rank, code, name, figure, quote, saved, className, type = "button", ...buttonProps }: PhoneRankRowProps) {
  const { price, changeRate, expected } = shownPriceOf(quote, saved);
  const shownPrice = price !== null && Number.isFinite(price) ? formatPrice(price, isIndexCode(code)) : null;
  const rate: RankFigure | null =
    changeRate !== null && Number.isFinite(changeRate)
      ? { text: formatPercent(changeRate), direction: directionOf(Math.round(changeRate * 100) / 100) }
      : null;
  const rateLeads = figure === "changeRate";
  const lead = rateLeads ? rate : figure;

  return (
    <button type={type} className={className ? `phone-rank-row ${className}` : "phone-rank-row"} {...buttonProps}>
      <span className="phone-rank-row-no num">{rank}</span>
      <span className="phone-rank-row-name" data-symbol-name="">
        {name}
      </span>
      <span className="phone-rank-row-values num">
        <span className="phone-rank-row-figure" data-direction={lead?.direction ?? undefined}>
          {lead?.text ?? <span aria-hidden="true">—</span>}
        </span>
        <span className="phone-rank-row-quote">
          <span className="phone-rank-row-price">
            {shownPrice ?? <span aria-hidden="true">—</span>}
            {expected && shownPrice !== null && <ExpectedMark />}
          </span>
          {!rateLeads && rate !== null && (
            <span className="phone-rank-row-rate" data-direction={rate.direction ?? undefined}>
              {rate.text}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
