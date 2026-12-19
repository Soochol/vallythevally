import { BreadthXrayCard } from "./BreadthXrayCard";
import { MaThrustCard } from "./MaThrustCard";
import { MarketSection } from "./MarketSection";
import { MARKET_SECTIONS } from "./marketSections";

const SECTION = MARKET_SECTIONS[5];

export function BreadthSection({ enabled }: { enabled: boolean }) {
  return (
    <MarketSection section={SECTION}>
      <div className="mk-pair">
        <BreadthXrayCard enabled={enabled} />
        <MaThrustCard enabled={enabled} />
      </div>
    </MarketSection>
  );
}
