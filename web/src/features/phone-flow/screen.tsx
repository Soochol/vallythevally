import type { PhoneScreenProps } from "../phone-shell";
import { PhoneHeaderPortal } from "../phone-shell/headerPortal";
import { PHONE_FLOW_VIEWS, type PhoneFlowViewId } from "../phone-shell/places";
import { PhoneViewChoice } from "../phone-shell/PhoneViewChoice";
import { PageStage } from "../page-rail/PageStage";
import { Skeleton } from "../overlay/State";
import { InvestorsSection } from "./InvestorsSection";
import { ProgramSection } from "./ProgramSection";
import { WhaleSection } from "./WhaleSection";
import "./phoneFlow.css";

const FLOW_CHOICES = PHONE_FLOW_VIEWS.map((view) => ({ value: view.id, label: view.label }));

export default function PhoneFlowScreen({
  liveActive,
  section,
  onOpenStock,
  onSetSection,
}: PhoneScreenProps) {
  const view: PhoneFlowViewId = PHONE_FLOW_VIEWS.find((item) => item.id === section)?.id ?? "index";

  const renderView = () => {
    switch (view) {
      case "index":
        return <PageStage page="market" fallback={<Skeleton shape="card" rows={4} />} />;
      case "whale":
        return <WhaleSection live={liveActive} onOpenStock={onOpenStock} />;
      case "program":
        return <ProgramSection live={liveActive} onOpenStock={onOpenStock} />;
      case "investors":
        return <InvestorsSection live={liveActive} />;
      default: {
        const exhaustive: never = view;
        return exhaustive;
      }
    }
  };

  return (
    <div className="phone-shell-screen phone-flow" data-testid="phone-flow-screen" data-flow-section={view}>
      {view !== "index" && (
        <PhoneHeaderPortal
          owner="flow"
          statusSlot={
            <span className="phone-header-status" data-testid="phone-flow-header-status">
              <span className="phone-header-status-dot" aria-hidden="true" />
              <span>실시간</span>
            </span>
          }
        />
      )}
      <PhoneViewChoice label="수급 보기" options={FLOW_CHOICES} value={view} onChange={onSetSection} />
      <div className="phone-flow-panel" data-flow-view={view}>
        {renderView()}
      </div>
    </div>
  );
}
