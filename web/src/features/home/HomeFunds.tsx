import { useRef } from "react";
import type { SymbolTarget } from "../../stores/layout";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { HomeEtfFlows } from "./HomeEtfFlows";
import { HOME_WHALE_LIMIT } from "./homeModel";
import { HomeWhaleList } from "./HomeWhaleList";
import { useSeen } from "./useSeen";

const SECTION = sectionOf("funds");

export function HomeFunds({ whalesShown, onPickSymbol }: { readonly whalesShown: boolean; readonly onPickSymbol: (target: SymbolTarget) => void }) {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  return (
    <MarketSection section={SECTION} sectionRef={ref} headline={whalesShown ? undefined : "ETF에 들어온 자금"}>
      <div className="home-columns" data-columns={whalesShown ? "two" : undefined}>
        <HomeEtfFlows enabled={seen} />
        {whalesShown && <HomeWhaleList limit={HOME_WHALE_LIMIT} onPick={({ code, name }) => onPickSymbol({ code, name })} />}
      </div>
    </MarketSection>
  );
}
