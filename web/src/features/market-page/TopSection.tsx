import type { Ref } from "react";
import { sectionOf } from "./marketSections";
import { FlowChartPanel, type FlowPicker } from "./FlowChartPanel";
import { IndexCards } from "./IndexCards";
import { InstitutionRail } from "./InstitutionRail";
import { MarketSection } from "./MarketSection";
import { MarketStatus } from "./MarketStatus";
import type { FlowPeriod, FlowUnit } from "./flowPeriod";
import type { TopSelectionControls } from "./topSelection";
import { useFlowFigures } from "./useFlowFigures";

const TOP = sectionOf("top");

export function TopSection({
  selection,
  period,
  unit,
  picker,
  cardsRef,
  enabled,
}: {
  selection: TopSelectionControls;
  period: FlowPeriod;
  unit: FlowUnit;
  picker: FlowPicker;
  cardsRef: Ref<HTMLDivElement>;
  enabled: boolean;
}) {
  const isFutures = selection.target === "futures";
  const { figures, detailCoverage } = useFlowFigures(selection.market, period, enabled && !isFutures);
  return (
    <MarketSection section={TOP}>
      <div className="mk-top" data-target={selection.target}>
        <div className="mk-top-main">
          <div ref={cardsRef} className="mk-top-cards">
            <IndexCards target={selection.target} onSelectTarget={selection.selectTarget} enabled={enabled} />
          </div>
          <div className="mk-top-body">
            <FlowChartPanel selection={selection} period={period} unit={unit} picker={picker} enabled={enabled} />
            <MarketStatus selection={selection} figures={figures} enabled={enabled} />
          </div>
        </div>
        {!isFutures && (
          <InstitutionRail market={selection.market} period={period} figures={figures} detailCoverage={detailCoverage} lines={selection.lines} onToggle={selection.toggleLine} />
        )}
      </div>
    </MarketSection>
  );
}
