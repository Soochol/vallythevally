import { MarketSection } from "./MarketSection";
import { MARKET_SECTIONS } from "./marketSections";
import type { RrgMode } from "./marketUrlState";
import { RrgQuadrantCard, type RrgPinRequest } from "./RrgQuadrantCard";
import { SectorCard } from "./SectorCard";
import { SectorRankTable } from "./SectorRankTable";

const SECTION = MARKET_SECTIONS[3];

export function SectorsSection({ rrgMode, onRrgModeChange, rrgPin, onPickSector, enabled }: { rrgMode: RrgMode; onRrgModeChange: (next: RrgMode) => void; rrgPin: RrgPinRequest | null; onPickSector: (code: string) => void; enabled: boolean }) {
  return (
    <MarketSection section={SECTION}>
      <div className="mk-pair">
        <SectorCard onPick={onPickSector} enabled={enabled} />
        <RrgQuadrantCard mode={rrgMode} onModeChange={onRrgModeChange} externalPin={rrgPin} enabled={enabled} />
      </div>
      <SectorRankTable onPick={onPickSector} enabled={enabled} />
    </MarketSection>
  );
}
