import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { EmptyState, SectionTabs } from "../phone-ui";
import { FLOW_SECTION_ITEMS, type FlowSectionId, resolveFlowSection } from "./flowModel";
import { ProgramSection } from "./ProgramSection";
import { WhaleSection } from "./WhaleSection";
import "./phoneFlow.css";

export default function PhoneFlowScreen({
  liveActive,
  symbol,
  section,
  onOpenStock,
  onSetSection,
  onBack,
  onOpenSearch,
}: PhoneScreenProps) {
  const activeSection = resolveFlowSection(section);

  const renderSection = (current: FlowSectionId) => {
    switch (current) {
      case "whale":
        return <WhaleSection live={liveActive} onOpenStock={onOpenStock} />;
      case "program":
        return <ProgramSection live={liveActive} symbol={symbol} onOpenStock={onOpenStock} />;
      case "investors":
        return (
          <div className="phone-flow-scroll" data-testid="flow-investors-section">
            <EmptyState kind="none" title="준비 중입니다" />
          </div>
        );
      case "brokers":
        return (
          <div className="phone-flow-scroll" data-testid="flow-brokers-section">
            <EmptyState kind="none" title="준비 중입니다" />
          </div>
        );
      default: {
        const exhaustive: never = current;
        return exhaustive;
      }
    }
  };

  return (
    <div className="phone-shell-screen phone-flow" data-testid="phone-flow-screen" data-flow-section={activeSection}>
      <PhoneShellHeader title="수급" onBack={onBack} onOpenSearch={onOpenSearch} />
      <SectionTabs<FlowSectionId>
        label="수급 구획"
        idPrefix="phone-flow"
        items={FLOW_SECTION_ITEMS}
        value={activeSection}
        onChange={onSetSection}
        className="phone-flow-tabs"
        panelClassName="phone-flow-panel"
      >
        {renderSection(activeSection)}
      </SectionTabs>
    </div>
  );
}
