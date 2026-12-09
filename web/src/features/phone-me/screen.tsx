import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { AccountMenuSheetPart } from "../account-menu/AccountMenuSheetPart";
import { AccumulateIcon, BacktestIcon, JournalIcon } from "../icons";
import type { JournalTrade } from "../journal-page/journalTypes";
import { isPageShown, type PageId, pathOfPage } from "../page-rail/pages";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { SectionTabs } from "../phone-ui";
import { Attribution } from "../status/attribution";
import { MeAccountSection } from "./MeAccountSection";
import { MeAccumulateSection } from "./MeAccumulateSection";
import { MeBacktestSection } from "./MeBacktestSection";
import { MeHeader } from "./MeHeader";
import { MeJournalChartView } from "./MeJournalChartView";
import {
  createInitialJournalViewState,
  MeJournalSection,
  type MeJournalViewState,
} from "./MeJournalSection";
import { DEFAULT_ME_SECTION, ME_SECTIONS, type MeSectionId, parseMeSection } from "./meModel";
import "./phone-me.css";

interface SelectedJournalTrade {
  readonly trade: JournalTrade;
  readonly today: string;
  readonly afterCost: boolean;
}

export default function PhoneMeScreen({
  active,
  liveActive,
  scrollRef,
  section,
  onOpenStock,
  onSetSection,
  onOpenSearch,
}: PhoneScreenProps) {
  const navigate = useNavigate();
  const accumulateShown = isPageShown("accumulate", usePublicMode());
  const sections = accumulateShown ? ME_SECTIONS : ME_SECTIONS.filter((entry) => entry.id !== "accumulate");
  const parsedSection = parseMeSection(section);
  const activeSection: MeSectionId = sections.some((entry) => entry.id === parsedSection) ? parsedSection : DEFAULT_ME_SECTION;
  const [selectedTrade, setSelectedTrade] = useState<SelectedJournalTrade | null>(null);
  const [journalViewState, setJournalViewState] = useState<MeJournalViewState>(createInitialJournalViewState);

  const openPage = useCallback(
    (target: Exclude<PageId, "home" | "workspace">) => {
      useSelectionStore.getState().closeDialog();
      navigate(pathOfPage(target));
    },
    [navigate],
  );

  const handleSelectTrade = useCallback((trade: JournalTrade, today: string, afterCost: boolean) => {
    setSelectedTrade({ trade, today, afterCost });
  }, []);

  if (selectedTrade !== null) {
    return (
      <MeJournalChartView
        trade={selectedTrade.trade}
        today={selectedTrade.today}
        initialAfterCost={selectedTrade.afterCost}
        onBack={() => setSelectedTrade(null)}
        onOpenStock={(symbol) => onOpenStock(symbol)}
      />
    );
  }

  return (
    <div className="phone-shell-screen" data-testid="phone-me-screen">
      <MeHeader onOpenSearch={onOpenSearch} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <SectionTabs<MeSectionId>
          label="내 것 구획"
          idPrefix="phone-me"
          items={sections}
          value={activeSection}
          onChange={onSetSection}
          className="phone-me-section-tabs"
        >
          {activeSection === "account" && (
            <MeAccountSection
              active={active}
              liveActive={liveActive}
              onOpenStock={(symbol) => onOpenStock(symbol)}
            />
          )}
          {activeSection === "journal" && (
            <MeJournalSection
              active={active}
              onOpenJournalPage={() => openPage("journal")}
              onSelectTrade={handleSelectTrade}
              viewState={journalViewState}
              onViewStateChange={setJournalViewState}
            />
          )}
          {activeSection === "accumulate" && (
            <MeAccumulateSection
              active={active}
              onOpenAccumulatePage={() => openPage("accumulate")}
            />
          )}
          {activeSection === "backtest" && (
            <MeBacktestSection
              active={active}
              onOpenBacktestPage={() => openPage("backtest")}
            />
          )}
        </SectionTabs>

        <div className="phone-me-divider">
          <AccountMenuSheetPart onDone={() => {}} />
        </div>

        <div className="phone-me-pages" role="group" aria-label="내 것 전체 화면">
          <button type="button" className="phone-me-page-btn" onClick={() => openPage("journal")}>
            <JournalIcon size={16} />
            <span>매매 복기</span>
          </button>
          <button type="button" className="phone-me-page-btn" onClick={() => openPage("backtest")}>
            <BacktestIcon size={16} />
            <span>백테스트</span>
          </button>
          {accumulateShown && (
            <button type="button" className="phone-me-page-btn" onClick={() => openPage("accumulate")}>
              <AccumulateIcon size={16} />
              <span>모으기</span>
            </button>
          )}
        </div>

        <div className="phone-me-foot">
          <Attribution
            text="Lightweight Charts™"
            className="inline-flex min-h-11 items-center text-xs text-text-3 underline underline-offset-2"
          />
        </div>
      </div>
    </div>
  );
}
