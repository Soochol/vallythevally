import type { RefObject } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketIndex } from "../../session/marketOverview";
import { MARKET_LABEL } from "./derivedFormat";
import { formatLevel, signedEok, signedRate, toneOf } from "./marketFormat";
import { Freshness, type FreshnessSource } from "../pages/Freshness";
import type { MarketNavEntry, MarketView } from "./marketSections";
import { MARKETS } from "./marketUrlState";

function SummaryMarket({ market, enabled }: { market: Market; enabled: boolean }) {
  const part = useMarketIndex(market, { enabled }).data?.index;
  const index = part?.status === "ok" ? part.value : null;
  return (
    <span className="mk-summary-item" data-market={market}>
      <span className="mk-summary-key">{MARKET_LABEL[market]}</span>
      <b className="mk-num" data-tone={index === null ? undefined : toneOf(index.changeRate)}>{index === null ? "—" : formatLevel(index.level)}</b>
      {index !== null && <span className="mk-num" data-tone={toneOf(index.changeRate)}>{signedRate(index.changeRate)}</span>}
    </span>
  );
}

function SummaryFlows({ label, pick, enabled }: { label: string; pick: "foreignEok" | "institutionEok"; enabled: boolean }) {
  const kospi = useMarketIndex("kospi", { enabled }).data?.investors;
  const kosdaq = useMarketIndex("kosdaq", { enabled }).data?.investors;
  const valueOf = (part: typeof kospi) => (part?.status === "ok" && part.value !== null ? Number(part.value[pick]) : null);
  const [first, second] = [valueOf(kospi), valueOf(kosdaq)];
  const cell = (value: number | null) => <b className="mk-num" data-tone={value === null ? undefined : toneOf(value)}>{value === null ? "—" : signedEok(value)}</b>;
  return (
    <span className="mk-summary-item" data-summary={pick}>
      <span className="mk-summary-key">{label}</span>
      {cell(first)}
      <span className="mk-summary-key">/</span>
      {cell(second)}
    </span>
  );
}

export function MarketBar({
  barRef,
  nav,
  active,
  summaryShown,
  onSelect,
  freshness,
  enabled,
}: {
  barRef: RefObject<HTMLDivElement | null>;
  nav: readonly MarketNavEntry[];
  active: MarketView;
  summaryShown: boolean;
  onSelect: (view: MarketView) => void;
  freshness: FreshnessSource;
  enabled: boolean;
}) {
  return (
    <div className="mk-bar" ref={barRef}>
      <nav className="mk-nav" aria-label="보기">
        {nav.map((entry) => (
          <button key={entry.view} type="button" className="mk-nav-btn" data-view={entry.view} aria-current={active === entry.view ? "true" : undefined} onClick={() => onSelect(entry.view)}>
            {entry.label}
          </button>
        ))}
      </nav>
      {summaryShown && (
        <div className="mk-summary mk-num" data-testid="market-summary" aria-label="지수 요약">
          {MARKETS.map((market) => <SummaryMarket key={market} market={market} enabled={enabled} />)}
          <SummaryFlows label="외국인" pick="foreignEok" enabled={enabled} />
          <SummaryFlows label="기관" pick="institutionEok" enabled={enabled} />
        </div>
      )}
      <Freshness source={freshness} />
    </div>
  );
}
