import { useRef } from "react";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { HomeEtfFlows } from "./HomeEtfFlows";
import { useSeen } from "./useSeen";

const SECTION = sectionOf("funds");

export function HomeFunds() {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  return (
    <MarketSection section={SECTION} sectionRef={ref} title="ETF에 들어온 자금">
      <HomeEtfFlows enabled={seen} />
    </MarketSection>
  );
}
