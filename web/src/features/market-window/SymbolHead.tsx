import { memo, type ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { formatDecimal, formatPrice } from "../../lib/format";
import { Badge } from "../ui/Badge";
import { InlineSymbolInput } from "./InlineSymbolInput";
import { priceTone } from "./PriceLadder";

interface Props {
  readonly windowId: WindowId;
  readonly code: SymbolCode;
  readonly name: string | null;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly nxtTraded: boolean;
  readonly nxtLabel?: string;
  readonly mock: boolean;
  readonly testIdPrefix?: string;
  readonly summary?: ReactNode;
  readonly trailing?: ReactNode;
}

const ARROW = { up: "▲", down: "▼", flat: "" } as const;

export const SymbolHead = memo(function SymbolHead({ windowId, code, name, lastPrice, previousClose, nxtTraded, nxtLabel = "NXT", mock, testIdPrefix = "order-symbol", summary, trailing }: Props) {
  const tone = lastPrice === null ? "flat" : priceTone(lastPrice, previousClose);
  const rate = lastPrice !== null && previousClose !== null && previousClose > 0 ? ((lastPrice - previousClose) / previousClose) * 100 : null;
  return (
    <div className="mw-head" data-testid={`${testIdPrefix}-head`} data-mock={mock ? "" : undefined}>
      <InlineSymbolInput windowId={windowId} code={code} name={name} className="mw-head-name" testId={`${testIdPrefix}-name`} />
      {nxtTraded && <span className="mw-head-nxt" data-testid={`${testIdPrefix}-nxt`}><Badge>{nxtLabel}</Badge></span>}
      <span className="mw-head-price" data-testid={`${testIdPrefix}-price`} data-tone={tone}>{lastPrice === null ? "-" : formatPrice(lastPrice, false)}</span>
      {rate !== null && <span className="mw-head-rate" data-tone={tone}>{ARROW[tone]}{formatDecimal(Math.abs(rate))}%</span>}
      {summary}
      {trailing}
    </div>
  );
});
