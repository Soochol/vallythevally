import type { Ref } from "react";
import type { Market } from "../../../api/generated/Market";
import { useMarketIndex } from "../../../session/marketOverview";
import { useOverviewOn } from "../../status/marketFeed";
import { MARKET_LABEL } from "../derivedFormat";
import { formatLevel, pointChangeOf, signedPoints, signedRate, toneOf } from "../marketFormat";
import { MARKETS } from "../marketUrlState";

function MarketButton({ market, selected, onSelect, enabled }: { market: Market; selected: boolean; onSelect: (market: Market) => void; enabled: boolean }) {
  const part = useMarketIndex(market, { enabled }).data?.index;
  const index = part?.status === "ok" ? part.value : null;
  const tone = index === null ? undefined : toneOf(index.changeRate);
  return (
    <button type="button" className="rv-market" data-market={market} aria-pressed={selected} onClick={() => onSelect(market)}>
      <span className="rv-market-name">
        {MARKET_LABEL[market]}{" "}
        <span className="rv-market-change mk-num" data-tone={tone}>
          {index !== null && `${signedRate(index.changeRate)} (${signedPoints(pointChangeOf(index.level, index.changeRate))})`}
        </span>
      </span>
      <b className="rv-market-level mk-num" data-tone={tone}>{index === null ? "—" : formatLevel(index.level)}</b>
    </button>
  );
}

export function MarketPicker({ market, onSelect, groupRef, enabled }: { market: Market; onSelect: (market: Market) => void; groupRef: Ref<HTMLElement>; enabled: boolean }) {
  const indexOn = useOverviewOn("index") && enabled;
  return (
    <section ref={groupRef} className="rv-markets" aria-label="시장 고르기">
      {MARKETS.map((id) => <MarketButton key={id} market={id} selected={id === market} onSelect={onSelect} enabled={indexOn} />)}
    </section>
  );
}
