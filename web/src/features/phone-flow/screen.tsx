import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { SectionTabs } from "../phone-ui";
import { BrokersSection } from "./BrokersSection";
import { FLOW_SECTION_ITEMS, type FlowSectionId, resolveFlowSection } from "./flowModel";
import { InvestorsSection } from "./InvestorsSection";
import { ProgramSection } from "./ProgramSection";
import { WhaleSection } from "./WhaleSection";
import "./phoneFlow.css";

export default function PhoneFlowScreen({
  active,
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
        return <ProgramSection active={active} live={liveActive} symbol={symbol} onOpenStock={onOpenStock} />;
      case "investors":
        return <InvestorsSection live={liveActive} symbol={symbol} onOpenStock={onOpenStock} />;
      case "brokers":
        return <BrokersSection active={active} live={liveActive} symbol={symbol} onOpenStock={onOpenStock} />;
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
