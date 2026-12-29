import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { MarginRateTag } from "./MarginRateTag";

export type TaggedSymbol = Pick<SymbolInfo, "nxtEnabled" | "marginRate">;

interface Props {
  readonly symbol: TaggedSymbol | null;
  readonly testIdPrefix: string;
}

const nxtTitle = (symbol: TaggedSymbol): string => (symbol.nxtEnabled ? "NXT 지원" : "NXT 미지원");

export function symbolTagsText(symbol: TaggedSymbol): string {
  return symbol.marginRate === undefined ? nxtTitle(symbol) : `${nxtTitle(symbol)}\n증거금률 ${symbol.marginRate}%`;
}

export function SymbolTags({ symbol, testIdPrefix }: Props) {
  if (symbol === null) return null;
  return (
    <>
      <span className="win-tag mw-head-nxt" title={nxtTitle(symbol)} data-off={symbol.nxtEnabled ? undefined : ""} data-testid={`${testIdPrefix}-nxt`}>{symbol.nxtEnabled ? "NXT" : "KRX만"}</span>
      <MarginRateTag rate={symbol.marginRate} testId={`${testIdPrefix}-margin`} />
    </>
  );
}
