import { useCallback, useEffect, useId, useRef } from "react";
import { InvestorsIcon, ProgramIcon, WhaleIcon } from "../../ui/icons";
import {
  PhoneBottomBar,
  type PhoneBottomBarItems,
  PhoneHeaderPortal,
  type PhoneScreenProps,
  usePhoneShellStore,
} from "../phone-shell";
import { panelDomId, tabDomId } from "../phone-ui";
import { type FlowSectionId, resolveFlowSection } from "./flowModel";
import { InvestorsSection } from "./InvestorsSection";
import { ProgramSection } from "./ProgramSection";
import { WhaleSection } from "./WhaleSection";
import "./phoneFlow.css";

const FLOW_BOTTOM_TABS: PhoneBottomBarItems<FlowSectionId> = [
  { id: "whale", label: "고래", icon: <WhaleIcon size={20} /> },
  { id: "program", label: "프로그램", icon: <ProgramIcon size={20} /> },
  { id: "investors", label: "투자자", icon: <InvestorsIcon size={20} /> },
];

export default function PhoneFlowScreen({
  active,
  liveActive,
  section,
  onOpenStock,
  onSetSection,
}: PhoneScreenProps) {
  const tabPrefix = useId();
  const storedFlowTab = usePhoneShellStore((state) => state.flowTab);
  const setFlowTab = usePhoneShellStore((state) => state.setFlowTab);
  const appliedSectionRef = useRef<string | null>(null);

  const activeSection: FlowSectionId =
    section !== null && section !== appliedSectionRef.current
      ? resolveFlowSection(section)
      : storedFlowTab;

  useEffect(() => {
    if (!active) {
      if (section !== appliedSectionRef.current) {
        appliedSectionRef.current = section;
      }
      return;
    }
    if (section === appliedSectionRef.current) return;
    appliedSectionRef.current = section;
    if (section !== null) {
      setFlowTab(resolveFlowSection(section));
    }
  }, [active, section, setFlowTab]);

  const handleSectionSelect = useCallback(
    (next: FlowSectionId) => {
      setFlowTab(next);
      onSetSection(next);
    },
    [setFlowTab, onSetSection],
  );

  const renderSection = (current: FlowSectionId) => {
    switch (current) {
      case "whale":
        return <WhaleSection live={liveActive} onOpenStock={onOpenStock} />;
      case "program":
        return <ProgramSection live={liveActive} onOpenStock={onOpenStock} />;
      case "investors":
        return <InvestorsSection live={liveActive} />;
      default: {
        const exhaustive: never = current;
        return exhaustive;
      }
    }
  };

  return (
    <div
      className="phone-shell-screen phone-flow"
      data-testid="phone-flow-screen"
      data-flow-section={activeSection}
    >
      <PhoneHeaderPortal
        owner="flow"
        active={active}
        statusSlot={
          <span className="phone-header-status" data-testid="phone-flow-header-status">
            <span className="phone-header-status-dot" aria-hidden="true" />
            <span>실시간</span>
          </span>
        }
      />

      <div
        id={panelDomId(tabPrefix, activeSection)}
        role="tabpanel"
        aria-labelledby={tabDomId(tabPrefix, activeSection)}
        className="phone-flow-panel"
      >
        {renderSection(activeSection)}
      </div>

      <PhoneBottomBar
        label="시장 수급 하단 메뉴"
        idPrefix={tabPrefix}
        items={FLOW_BOTTOM_TABS}
        activeId={activeSection}
        onSelect={handleSectionSelect}
      />
    </div>
  );
}
