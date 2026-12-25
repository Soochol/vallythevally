import { useRef } from "react";
import type { SymbolTarget } from "../../stores/layout";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { HomeEtfAccumulation } from "./HomeEtfAccumulation";
import { HomeEtfFlows } from "./HomeEtfFlows";
import { HOME_WHALE_LIMIT } from "./homeModel";
import { HomeWhaleList, useHomeWhales } from "./HomeWhaleList";
import { useSeen } from "./useSeen";

const SECTION = sectionOf("funds");

export function HomeFunds({ signedIn, onPickSymbol }: { readonly signedIn: boolean; readonly onPickSymbol: (target: SymbolTarget) => void }) {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  const whales = useHomeWhales(HOME_WHALE_LIMIT);
  const whalesShown = signedIn && whales.length > 0;
  return (
    <MarketSection section={SECTION} sectionRef={ref} title={whalesShown ? undefined : "ETF에 들어온 자금"}>
      <div className="home-columns" data-columns={whalesShown ? "three" : signedIn ? "two" : undefined}>
        <HomeEtfFlows enabled={seen} />
        {signedIn && <HomeEtfAccumulation enabled={seen} onPick={onPickSymbol} />}
        {whalesShown && <HomeWhaleList rows={whales} onPick={({ code, name }) => onPickSymbol({ code, name })} />}
      </div>
    </MarketSection>
  );
}
