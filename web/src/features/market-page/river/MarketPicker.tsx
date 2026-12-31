import type { Ref } from "react";
import type { Market } from "../../../api/generated/Market";
import { useMarketIndex } from "../../../session/marketOverview";
import { useOverviewOn } from "../../status/marketFeed";
import { MARKET_LABEL } from "../derivedFormat";
import { formatLevel, pointChangeOf, signedPoints, signedRate, toneOf } from "../marketFormat";
import { MARKETS } from "../marketUrlState";
import { marketLightShape } from "./marketLight";

function useIndexTone(market: Market, enabled: boolean) {
  const part = useMarketIndex(market, { enabled }).data?.index;
  const index = part?.status === "ok" ? part.value : null;
  return { index, tone: index === null ? undefined : toneOf(index.changeRate) };
}

function MarketLight({ market, enabled }: { market: Market; enabled: boolean }) {
  const { tone } = useIndexTone(market, enabled);
  return <span className="rv-light" aria-hidden="true" data-tone={tone} data-market={market} style={{ clipPath: marketLightShape(market) }} />;
}

function MarketButton({ market, selected, onSelect, enabled }: { market: Market; selected: boolean; onSelect: (market: Market) => void; enabled: boolean }) {
  const { index, tone } = useIndexTone(market, enabled);
  return (
    <button type="button" className="rv-market" data-market={market} aria-pressed={selected} onClick={() => onSelect(market)}>
      <span className="rv-market-name">{MARKET_LABEL[market]}</span>
      <b className="rv-market-level mk-num" data-tone={selected ? tone : undefined}>{index === null ? "—" : formatLevel(index.level)}</b>
      <span className="rv-market-change mk-num" data-tone={tone}>
        {index !== null && `${signedRate(index.changeRate)} (${signedPoints(pointChangeOf(index.level, index.changeRate))})`}
      </span>
    </button>
  );
}

export function MarketPicker({ market, onSelect, groupRef, enabled, lit }: { market: Market; onSelect: (market: Market) => void; groupRef: Ref<HTMLElement>; enabled: boolean; lit: boolean }) {
  const indexOn = useOverviewOn("index") && enabled;
  return (
    <section ref={groupRef} className="rv-markets" aria-label="시장 고르기">
      {MARKETS.map((id) => <MarketButton key={id} market={id} selected={id === market} onSelect={onSelect} enabled={indexOn} />)}
      {lit && <MarketLight market={market} enabled={indexOn} />}
    </section>
  );
}
