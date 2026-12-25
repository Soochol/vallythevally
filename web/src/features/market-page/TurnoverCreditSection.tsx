import { useRef } from "react";
import { CreditCard } from "./CreditCard";
import { MarketSection } from "./MarketSection";
import { PeriodPicker, type PeriodPickerProps } from "./PeriodPicker";
import { TurnoverCard } from "./TurnoverCard";
import { FLOW_PERIODS, turnoverPeriodOf } from "./flowPeriod";
import { sectionOf } from "./marketSections";
import { useInView } from "./useInView";

const TURNOVER_PERIODS = FLOW_PERIODS.filter((period) => period !== "today");
const SECTION = sectionOf("turnoverCredit");

export function TurnoverCreditSection({ picker, enabled }: { picker: PeriodPickerProps; enabled: boolean }) {
  const { unit } = picker;
  const period = turnoverPeriodOf(picker.period);
  const sectionRef = useRef<HTMLElement>(null);
  const cardsEnabled = useInView(sectionRef) && enabled;
  return (
    <MarketSection section={SECTION} sectionRef={sectionRef} actions={<PeriodPicker {...picker} period={period} periods={TURNOVER_PERIODS} />}>
      <div className="mk-pair">
        <TurnoverCard period={period} unit={unit} enabled={cardsEnabled} />
        <CreditCard period={period} unit={unit} enabled={cardsEnabled} />
      </div>
    </MarketSection>
  );
}
