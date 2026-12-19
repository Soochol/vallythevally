import { CreditCard } from "./CreditCard";
import { MarketSection } from "./MarketSection";
import { TurnoverCard } from "./TurnoverCard";
import type { FlowPeriod, FlowUnit } from "./flowPeriod";
import { sectionOf } from "./marketSections";

const SECTION = sectionOf("turnoverCredit");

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
