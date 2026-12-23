import { CreditCard } from "./CreditCard";
import { MarketSection, type SectionFold } from "./MarketSection";
import { PeriodPicker, type PeriodPickerProps } from "./PeriodPicker";
import { TurnoverCard } from "./TurnoverCard";
import { sectionOf } from "./marketSections";

const SECTION = sectionOf("turnoverCredit");

export function TurnoverCreditSection({ picker, fold, enabled }: { picker: PeriodPickerProps; fold: SectionFold; enabled: boolean }) {
  const { period, unit } = picker;
  return (
    <MarketSection section={SECTION} fold={fold} actions={<PeriodPicker {...picker} />}>
      <div className="mk-pair">
        <TurnoverCard period={period} unit={unit} enabled={enabled} />
        <CreditCard period={period} unit={unit} enabled={enabled} />
      </div>
    </MarketSection>
  );
}
