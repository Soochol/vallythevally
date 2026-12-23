import { useRef } from "react";
import { CreditCard } from "./CreditCard";
import { MarketSection } from "./MarketSection";
import { PeriodPicker, type PeriodPickerProps } from "./PeriodPicker";
import { TurnoverCard } from "./TurnoverCard";
import { sectionOf } from "./marketSections";
import { useInView } from "./useInView";

const SECTION = sectionOf("turnoverCredit");

export function TurnoverCreditSection({ picker, enabled }: { picker: PeriodPickerProps; enabled: boolean }) {
  const { period, unit } = picker;
  const sectionRef = useRef<HTMLElement>(null);
  const cardsEnabled = useInView(sectionRef) && enabled;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} actions={<PeriodPicker {...picker} />}>
      <div className="mk-pair">
        <TurnoverCard period={period} unit={unit} enabled={cardsEnabled} />
        <CreditCard period={period} unit={unit} enabled={cardsEnabled} />
      </div>
    </MarketSection>
  );
}
