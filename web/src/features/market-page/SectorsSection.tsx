import { useCallback, useEffect, useRef, useState } from "react";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import type { RrgMode } from "./marketUrlState";
import { RrgQuadrantCard, type RrgPinRequest } from "./RrgQuadrantCard";
import { SectorCard } from "./SectorCard";
import { SectorRankTable } from "./SectorRankTable";
import { scrollBehavior } from "./useMarketScroll";

const SECTION = sectionOf("sectors");

export function SectorsSection({
  rrgMode,
  onRrgModeChange,
  enabled,
}: {
  rrgMode: RrgMode;
  onRrgModeChange: (next: RrgMode) => void;
  enabled: boolean;
}) {
  const [sectorPin, setSectorPin] = useState<RrgPinRequest | null>(null);
  const rrgScrollPending = useRef(false);

  const pickSector = useCallback(
    (code: string) => {
      onRrgModeChange("sectors");
      rrgScrollPending.current = true;
      setSectorPin((current) => ({ code, seq: (current?.seq ?? 0) + 1 }));
    },
    [onRrgModeChange],
  );

  const handleModeChange = useCallback(
    (next: RrgMode) => {
      if (next !== "sectors") setSectorPin(null);
      onRrgModeChange(next);
    },
    [onRrgModeChange],
  );

  useEffect(() => {
    if (!rrgScrollPending.current) return;
    const target = document.querySelector<HTMLElement>('[data-card="rrg"]');
    if (target === null) return;
    rrgScrollPending.current = false;
    target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }, [sectorPin]);

  return (
    <MarketSection section={SECTION}>
      <div className="mk-pair">
        <SectorCard onPick={pickSector} enabled={enabled} />
        <RrgQuadrantCard mode={rrgMode} onModeChange={handleModeChange} externalPin={sectorPin} enabled={enabled} />
      </div>
      <SectorRankTable onPick={pickSector} enabled={enabled} />
    </MarketSection>
  );
}
