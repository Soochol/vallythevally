import type { Ref } from "react";
import { MARKET_SECTIONS } from "./marketSections";
import { FlowChartPanel, type FlowPicker } from "./FlowChartPanel";
import { IndexCards } from "./IndexCards";
import { InstitutionRail } from "./InstitutionRail";
import { MarketSection } from "./MarketSection";
import { MarketStatus } from "./MarketStatus";
import type { FlowPeriod, FlowUnit } from "./flowPeriod";
import type { TopSelectionControls } from "./topSelection";
import { useFlowFigures } from "./useFlowFigures";

const TOP = MARKET_SECTIONS[0];

export function TopSection({ selection, period, unit, picker, cardsRef, enabled }: { selection: TopSelectionControls; period: FlowPeriod; unit: FlowUnit; picker: FlowPicker; cardsRef: Ref<HTMLDivElement>; enabled: boolean }) {
  const figures = useFlowFigures(selection.market, period, enabled);
  return (
    <MarketSection section={TOP}>
      <div className="mk-top">
        <div className="mk-top-main">
          <div ref={cardsRef} className="mk-top-cards">
            <IndexCards market={selection.market} onSelect={selection.selectMarket} enabled={enabled} />
          </div>
          <div className="mk-top-body">
            <FlowChartPanel selection={selection} period={period} unit={unit} picker={picker} enabled={enabled} />
            <MarketStatus market={selection.market} figures={figures} enabled={enabled} />
          </div>
        </div>
        <InstitutionRail market={selection.market} period={period} figures={figures} lines={selection.lines} onToggle={selection.toggleLine} />
      </div>
    </MarketSection>
  );
}
