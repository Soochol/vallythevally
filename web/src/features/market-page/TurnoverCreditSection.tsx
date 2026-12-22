import { CreditCard } from "./CreditCard";
import { MarketSection } from "./MarketSection";
import { PeriodPicker, type PeriodPickerProps } from "./PeriodPicker";
import { TurnoverCard } from "./TurnoverCard";
import { sectionOf } from "./marketSections";

const SECTION = sectionOf("turnoverCredit");

export function TurnoverCreditSection({ picker, enabled }: { picker: PeriodPickerProps; enabled: boolean }) {
  const { period, unit } = picker;
  return (
    <MarketSection section={SECTION} actions={<PeriodPicker {...picker} />}>
      <div className="mk-pair">
        <TurnoverCard period={period} unit={unit} enabled={enabled} />
        <CreditCard period={period} unit={unit} enabled={enabled} />
      </div>
    </MarketSection>
  );
}
