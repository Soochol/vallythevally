import { useCallback, useState, type Ref } from "react";
import type { MarketHover } from "./cumulativeLines";
import type { FlowPeriod, FlowUnit } from "./flowPeriod";
import { FuturesMarketCard, SpotMarketCard } from "./MarketCard";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import type { TopSelectionControls } from "./topSelection";

const TOP = sectionOf("top");

function sameMarketHover(a: MarketHover, b: MarketHover): boolean {
  if (a.kind !== b.kind || a.source !== b.source) return false;
  if (a.kind === "time" && b.kind === "time") return a.at === b.at && a.night === b.night;
  if (a.kind === "date" && b.kind === "date") return a.date === b.date;
  return false;
}

export function TopSection({
  selection,
  period,
  unit,
  cardsRef,
  enabled,
}: {
  selection: TopSelectionControls;
  period: FlowPeriod;
  unit: FlowUnit;
  cardsRef: Ref<HTMLElement>;
  enabled: boolean;
}) {
  const scopeKey = `${period}|${unit}`;
  const [hovered, setHovered] = useState<{ scope: string; hover: MarketHover } | null>(null);
  const hover = hovered !== null && hovered.scope === scopeKey ? hovered.hover : null;
  const onHover = useCallback(
    (next: MarketHover | null) => {
      setHovered((prev) => {
        if (next === null) return prev === null ? prev : null;
        if (prev !== null && prev.scope === scopeKey && sameMarketHover(prev.hover, next)) return prev;
        return { scope: scopeKey, hover: next };
      });
    },
    [scopeKey],
  );

  return (
    <MarketSection section={TOP}>
      <div
        className="mk-three"
        data-testid="market-three-up"
        data-lines={selection.lines.size > 0 ? "" : undefined}
        onPointerLeave={() => setHovered(null)}
      >
        <SpotMarketCard
          market="kospi"
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          headRef={cardsRef}
          enabled={enabled}
        />
        <SpotMarketCard
          market="kosdaq"
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          enabled={enabled}
        />
        <FuturesMarketCard
          selection={selection}
          period={period}
          unit={unit}
          hover={hover}
          onHover={onHover}
          enabled={enabled}
        />
      </div>
    </MarketSection>
  );
}
