import { MarginRateTag } from "./MarginRateTag";

interface Props {
  readonly marginRate: number | undefined;
  readonly nxtTraded: boolean;
  readonly testIdPrefix: string;
}

export function SymbolTags({ marginRate, nxtTraded, testIdPrefix }: Props) {
  return (
    <>
      <MarginRateTag rate={marginRate} testId={`${testIdPrefix}-margin`} />
      {nxtTraded && <span className="win-tag mw-head-nxt" data-testid={`${testIdPrefix}-nxt`}>NXT 지원</span>}
    </>
  );
}
