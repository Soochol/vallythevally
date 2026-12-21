import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import {
  direction as directionOf,
  formatMillionWonCompact,
  formatPercent,
  formatPrice,
} from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { RateBadge } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import {
  extractHorizontalCandle,
  HorizontalCandle,
  type HorizontalCandleData,
} from "./HorizontalCandle";
import type { PhoneDirection } from "./types";
import "./phoneUi.css";

export function formatStockRowTradeAmount(
  tradedMillionWon: number | undefined | null,
): string | null {
  if (
    tradedMillionWon === undefined ||
    tradedMillionWon === null ||
    !Number.isFinite(tradedMillionWon) ||
    tradedMillionWon <= 0
  ) {
    return null;
  }
  return formatMillionWonCompact(tradedMillionWon);
}

export interface PhoneStockRowProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  readonly code: SymbolCode;
  readonly name: string;
  readonly kind?: SymbolKind;
  readonly rank?: number;
  readonly tradedMillionWon?: number | null;
  readonly subText?: string | null;
  readonly signalText?: string | null;
  readonly candle?: HorizontalCandleData | null;
  readonly quote?: Quote | null;
  readonly price?: number | null;
  readonly changeRate?: number | null;
  readonly direction?: PhoneDirection;
  readonly expected?: boolean;
  readonly badges?: ReactNode;
  readonly unknown?: boolean;
  readonly hideMetrics?: boolean;
  readonly rowRef?: Ref<HTMLButtonElement>;
  readonly nameId?: string;
  readonly priceId?: string;
  readonly rateId?: string;
  readonly unknownId?: string;
}

export function PhoneStockRow({
  code,
  name,
  kind,
  rank,
  tradedMillionWon,
  subText,
  signalText,
  candle,
  quote,
  price,
  changeRate,
  direction,
  expected = false,
  badges,
  unknown = false,
  hideMetrics = false,
  rowRef,
  nameId,
  priceId,
  rateId,
  unknownId,
  className,
  type = "button",
  ...buttonProps
}: PhoneStockRowProps) {
  const isIndex = isIndexCode(code);
  const letterOnly = kind === "etf" || kind === "etn";
  const resolvedCandle = candle !== undefined ? candle : extractHorizontalCandle(quote);
  const cleanSub =
    subText !== undefined && subText !== null && subText !== ""
      ? subText
      : formatStockRowTradeAmount(
          tradedMillionWon !== undefined ? tradedMillionWon : quote?.tradedMillionWon,
        );
  const cleanSignal =
    signalText !== undefined && signalText !== null && signalText !== "" ? signalText : null;
  const hasSubLine = !unknown && (cleanSub !== null || cleanSignal !== null);

  const resolvedPrice = price !== undefined ? price : (quote?.price ?? null);
  const resolvedRate = changeRate !== undefined ? changeRate : (quote?.changeRate ?? null);
  const validPrice = resolvedPrice !== null && Number.isFinite(resolvedPrice) ? resolvedPrice : null;
  const validRate = resolvedRate !== null && Number.isFinite(resolvedRate) ? resolvedRate : null;
  const resolvedDirection: PhoneDirection =
    direction ??
    (validRate !== null ? directionOf(Math.round(validRate * 100) / 100) : "flat");

  return (
    <button
      ref={rowRef}
      type={type}
      data-unknown={unknown ? "true" : undefined}
      className={className ? `phone-stock-row ${className}` : "phone-stock-row"}
      {...buttonProps}
    >
      {rank !== undefined && <span className="phone-stock-row-rank num">{rank}</span>}
      <SymbolMark code={code} name={name} size="list" letterOnly={letterOnly} />
      <span className="phone-stock-row-main">
        <span className="phone-stock-row-title">
          <span id={nameId} className="phone-stock-row-name" data-symbol-name="">
            {name}
          </span>
          {badges}
        </span>
        {hasSubLine && (
          <span className="phone-stock-row-sub num">
            {cleanSub}
            {cleanSub !== null && cleanSignal !== null ? " · " : null}
            {cleanSignal !== null && <em className="phone-stock-row-signal">{cleanSignal}</em>}
          </span>
        )}
      </span>
      {!hideMetrics &&
        (unknown ? (
          <span id={unknownId} className="phone-stock-row-unknown">
            찾을 수 없음
          </span>
        ) : (
          <>
            {resolvedCandle !== null && (
              <HorizontalCandle data={resolvedCandle} isIndex={isIndex} />
            )}
            <span className="phone-stock-row-quote num">
              <span id={priceId} className="phone-stock-row-price">
                {validPrice !== null ? (
                  formatPrice(validPrice, isIndex)
                ) : (
                  <span aria-hidden="true">—</span>
                )}
                {expected && validPrice !== null && (
                  <>
                    <span aria-hidden="true" title="예상체결가">
                      *
                    </span>
                    <span className="sr-only"> 예상체결</span>
                  </>
                )}
              </span>
              {validRate !== null ? (
                <RateBadge
                  id={rateId}
                  cell="changeRate"
                  direction={resolvedDirection}
                  className="phone-stock-row-rate"
                >
                  {formatPercent(validRate)}
                </RateBadge>
              ) : (
                <span id={rateId} className="phone-stock-row-rate" data-direction="flat">
                  <span aria-hidden="true">—</span>
                </span>
              )}
            </span>
          </>
        ))}
    </button>
  );
}
