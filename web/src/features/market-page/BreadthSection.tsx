import { BreadthXrayCard } from "./BreadthXrayCard";
import { MaThrustCard } from "./MaThrustCard";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";

const SECTION = sectionOf("breadth");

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
