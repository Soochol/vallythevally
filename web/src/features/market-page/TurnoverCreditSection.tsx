import { CreditCard } from "./CreditCard";
import { MarketSection } from "./MarketSection";
import { TurnoverCard } from "./TurnoverCard";
import type { FlowPeriod, FlowUnit } from "./flowPeriod";
import { MARKET_SECTIONS } from "./marketSections";

const SECTION = MARKET_SECTIONS[2];

export function TurnoverCreditSection({ period, unit, enabled }: { period: FlowPeriod; unit: FlowUnit; enabled: boolean }) {
  return (
    <MarketSection section={SECTION}>
      <div className="mk-pair">
        <TurnoverCard period={period} unit={unit} enabled={enabled} />
        <CreditCard period={period} unit={unit} enabled={enabled} />
      </div>
    </MarketSection>
  );
}
