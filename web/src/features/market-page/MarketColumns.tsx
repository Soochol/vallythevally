import type { ReactNode } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { MARKET_LABEL } from "./derivedFormat";
import { marketsOf } from "./marketUrlState";

export function MarketColumns({ scope, children }: { scope: MarketOverviewScope; children: (market: Market) => ReactNode }) {
  const markets = marketsOf(scope);
  return (
    <div className="mk-markets" data-count={markets.length}>
      {markets.map((market) => (
        <section key={market} className="mk-market" data-market={market} aria-label={MARKET_LABEL[market]}>
          {children(market)}
        </section>
      ))}
    </div>
  );
}

export function MarketHead({ market, children }: { market: Market; children?: ReactNode }) {
  return (
    <div className="mk-part-head">
      <h4>{MARKET_LABEL[market]}</h4>
      {children}
    </div>
  );
}
