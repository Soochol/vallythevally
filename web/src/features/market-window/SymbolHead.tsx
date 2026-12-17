import { memo, type ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { formatPercent, formatPrice } from "../../lib/format";
import { Badge } from "../ui/Badge";
import { WindowToolbar } from "../ui/WindowRows";
import { TickNumber } from "../ui/TickNumber";
import { useViOnset } from "../ui/useViOnset";
import { InlineSymbolInput } from "./InlineSymbolInput";
import { MarginRateTag } from "./MarginRateTag";
import { priceTone } from "./PriceLadder";

interface Props {
  readonly windowId: WindowId;
  readonly code: SymbolCode;
  readonly name: string | null;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly nxtTraded: boolean;
  readonly nxtLabel?: string;
  readonly marginRate?: number;
  readonly mock: boolean;
  readonly testIdPrefix?: string;
  readonly summary?: ReactNode;
  readonly trailing?: ReactNode;
}

export const SymbolHead = memo(function SymbolHead({ windowId, code, name, lastPrice, previousClose, nxtTraded, nxtLabel = "NXT", marginRate, mock, testIdPrefix = "order-symbol", summary, trailing }: Props) {
  const viOnset = useViOnset(code);
  const tone = lastPrice === null ? "flat" : priceTone(lastPrice, previousClose);
  const rate = lastPrice !== null && previousClose !== null && previousClose > 0 ? ((lastPrice - previousClose) / previousClose) * 100 : null;
  return (
    <WindowToolbar className="mw-head" data-testid={`${testIdPrefix}-head`} data-mock={mock ? "" : undefined} data-vi-onset={viOnset ? "" : undefined}>
      <InlineSymbolInput windowId={windowId} code={code} name={name} className="mw-head-name" testId={`${testIdPrefix}-name`} />
      {nxtTraded && <span className="mw-head-nxt" data-testid={`${testIdPrefix}-nxt`}><Badge>{nxtLabel}</Badge></span>}
      <MarginRateTag rate={marginRate} testId={`${testIdPrefix}-margin`} />
      <span className="mw-head-price" data-testid={`${testIdPrefix}-price`} data-tone={tone}>{lastPrice === null ? "-" : <TickNumber value={lastPrice} text={formatPrice(lastPrice, false)} scope={code} />}</span>
      {rate !== null && <span className="mw-head-rate" data-tone={tone}>{formatPercent(rate)}</span>}
      {summary}
      {trailing}
    </WindowToolbar>
  );
});
