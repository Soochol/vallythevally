import type { ReactNode } from "react";
import type { Market } from "../../api/generated/Market";
import { MARKET_LABEL } from "./derivedFormat";
import { MARKETS } from "./marketUrlState";

export function MarketColumns({ children }: { children: (market: Market) => ReactNode }) {
  return (
    <div className="mk-markets">
      {MARKETS.map((market) => (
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
