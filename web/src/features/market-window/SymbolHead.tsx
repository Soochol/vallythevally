import { memo, type ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { formatPercent, formatPrice } from "../../lib/format";
import { WindowToolbar } from "../ui/WindowRows";
import { TickNumber } from "../ui/TickNumber";
import { useViOnset } from "../ui/useViOnset";
import { InlineSymbolInput } from "./InlineSymbolInput";
import { priceTone } from "./PriceLadder";
import { SymbolTags, symbolTagsText, type TaggedSymbol } from "./SymbolTags";

interface Props {
  readonly windowId: WindowId;
  readonly code: SymbolCode;
  readonly name: string | null;
  readonly lastPrice: number | null;
  readonly previousClose: number | null;
  readonly expected?: boolean;
  readonly tagged: TaggedSymbol | null;
  readonly mock: boolean;
  readonly withPrice?: boolean;
  readonly testIdPrefix?: string;
  readonly summary?: ReactNode;
  readonly trailing?: ReactNode;
}

export const SymbolHead = memo(function SymbolHead({ windowId, code, name, lastPrice, previousClose, expected = false, tagged, mock, withPrice = true, testIdPrefix = "order-symbol", summary, trailing }: Props) {
  const viOnset = useViOnset(code);
  const tone = lastPrice === null ? "flat" : priceTone(lastPrice, previousClose);
  const rate = lastPrice !== null && previousClose !== null && previousClose > 0 ? ((lastPrice - previousClose) / previousClose) * 100 : null;
  return (
    <WindowToolbar className="mw-head" data-testid={`${testIdPrefix}-head`} data-mock={mock ? "" : undefined} data-vi-onset={viOnset ? "" : undefined}>
      <InlineSymbolInput windowId={windowId} code={code} name={name} hint={tagged === null ? undefined : symbolTagsText(tagged)} className="mw-head-name" testId={`${testIdPrefix}-name`} />
      <SymbolTags symbol={tagged} testIdPrefix={testIdPrefix} />
      {withPrice && <span className="mw-head-price" data-testid={`${testIdPrefix}-price`} data-tone={tone}>{lastPrice === null ? "-" : <TickNumber value={lastPrice} text={formatPrice(lastPrice, false)} scope={code} />}{expected && <span aria-hidden="true" title="예상체결가">*</span>}</span>}
      {withPrice && expected && <span className="sr-only">예상체결</span>}
      {withPrice && rate !== null && <span className="mw-head-rate" data-tone={tone}>{formatPercent(rate)}</span>}
      {summary}
      {trailing}
    </WindowToolbar>
  );
});
