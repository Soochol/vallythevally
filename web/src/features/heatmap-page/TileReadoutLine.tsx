import { shownPriceOf } from "../../lib/expectedQuote";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { type TileReadout, usePointedTile } from "./tileReadout";
import { useLiveQuote } from "./useLiveQuote";

function PointedTile({ row, themeName, themeTraded }: TileReadout) {
  const { price, changeRate: rate, expected } = shownPriceOf(useLiveQuote(row.code), row);
  const share = row.tradedMillionWon === null || themeTraded <= 0 ? null : `${((row.tradedMillionWon / themeTraded) * 100).toFixed(1)}%`;
  return (
    <>
      <b>{row.name}</b>
      <span>
        {price === null ? "–" : formatPrice(price, false)}
        {expected && <span aria-hidden="true">*</span>}
      </span>
      <span data-side={rate === null ? "none" : rateSide(rate)}>{rate === null ? "–" : formatPercent(rate)}</span>
      {row.tradedMillionWon !== null && <span>{formatKrwCompact(row.tradedMillionWon, "full")}</span>}
      {share && <span>{themeName} 안 {share}</span>}
    </>
  );
}

export function TileReadoutLine() {
  const pointed = usePointedTile();
  return (
    <div className="hm-readout" role="group" aria-label="가리킨 종목">
      {pointed && <PointedTile {...pointed} />}
    </div>
  );
}
