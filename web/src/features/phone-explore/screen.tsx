import { type ReactNode, useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { useScreens } from "../../api/screener";
import { useSelectionStore } from "../../stores/selection";
import {
  EtfIcon,
  FunnelIcon,
  HeatmapIcon,
  PreMarketIcon,
  ProgramIcon,
  RankingIcon,
  SearchIcon,
  SimilarIcon,
  ThemesIcon,
} from "../icons";
import { type PageId, pathOfPage } from "../page-rail/pages";
import {
  type PhoneScreenProps,
  PhoneShellHeader,
  tabForContentPage,
} from "../phone-shell";
import { ExploreRankingCard } from "./ExploreRankingCard";
import { ExploreScreensCard } from "./ExploreScreensCard";
import {
  EXPLORE_PENDING_TEXT,
  EXPLORE_SHORTCUTS,
  type ExploreRankingSliceId,
  type ExploreShortcutId,
  type ExploreShortcutSpec,
  isExploreRankingSlice,
  sliceLabelOf,
} from "./exploreModel";
import "./explore.css";

function shortcutIcon(id: ExploreShortcutId): ReactNode {
  switch (id) {
    case "screener":
      return <FunnelIcon size={20} />;
    case "ranking":
      return <RankingIcon size={20} />;
    case "flow":
      return <ProgramIcon size={20} />;
    case "heatmap":
      return <HeatmapIcon size={20} />;
    case "etf":
      return <EtfIcon size={20} />;
    case "premarket":
      return <PreMarketIcon size={20} />;
    case "themes":
      return <ThemesIcon size={20} />;
    case "similar":
      return <SimilarIcon size={20} />;
  }
}

export default function PhoneExploreScreen({
  scrollRef,
  section,
  onOpenStock,
  onOpenFlow,
  onSetSection,
  onOpenSearch,
}: PhoneScreenProps) {
  const navigate = useNavigate();
  const screensQuery = useScreens();
  const screenCount = screensQuery.data?.screens.length ?? 0;

  const [localSlice, setLocalSlice] = useState<ExploreRankingSliceId>(() =>
    isExploreRankingSlice(section) ? section : "tradeAmount",
  );
  const [expanded, setExpanded] = useState(false);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);

  const activeSlice: ExploreRankingSliceId = isExploreRankingSlice(section) ? section : localSlice;

  const handleSliceChange = useCallback(
    (next: ExploreRankingSliceId) => {
      setLocalSlice(next);
      onSetSection(next);
    },
    [onSetSection],
  );

  const openScreener = useCallback(() => {
    const selection = useSelectionStore.getState();
    selection.closeDialog();
    selection.setPhoneTab("screener");
  }, []);

  const openPage = useCallback(
    (page: Extract<PageId, "heatmap" | "etf">) => {
      const selection = useSelectionStore.getState();
      selection.closeDialog();
      selection.setPhoneTab(tabForContentPage(page));
      navigate(pathOfPage(page));
    },
    [navigate],
  );

  const handleShortcut = useCallback(
    (shortcut: ExploreShortcutSpec) => {
      switch (shortcut.action.kind) {
        case "screener":
          setPendingLabel(null);
          openScreener();
          return;
        case "ranking": {
          setPendingLabel(null);
          setExpanded(true);
          const el = scrollRef.current?.querySelector("#phone-explore-ranking");
          el?.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        case "flow":
          setPendingLabel(null);
          onOpenFlow();
          return;
        case "page":
          setPendingLabel(null);
          openPage(shortcut.action.page);
          return;
        case "pending":
          setPendingLabel(shortcut.label);
          return;
      }
    },
    [openScreener, scrollRef, onOpenFlow, openPage],
  );

  const subtitleOf = (shortcut: ExploreShortcutSpec): string => {
    if (shortcut.id === "screener") {
      return screenCount > 0 ? `조건식 ${screenCount}` : shortcut.defaultSubtitle;
    }
    if (shortcut.id === "ranking") {
      return sliceLabelOf(activeSlice);
    }
    return shortcut.defaultSubtitle;
  };

  return (
    <div className="phone-shell-screen" data-phone-screen="explore">
      <PhoneShellHeader title="탐색" onOpenSearch={onOpenSearch} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <div className="phone-explore">
          <button
            type="button"
            className="phone-explore-search"
            aria-label="종목 · 조건식 · 기능 찾기"
            onClick={onOpenSearch}
          >
            <SearchIcon size={16} />
            <span className="phone-explore-search-text">종목 · 조건식 · 기능 찾기</span>
            <span className="phone-explore-search-hint">탐색 탭 두 번</span>
          </button>

          <div className="phone-explore-tiles" role="group" aria-label="탐색 바로가기">
            {EXPLORE_SHORTCUTS.map((shortcut) => (
              <button
                key={shortcut.id}
                type="button"
                aria-label={shortcut.label}
                data-explore-tile={shortcut.id}
                data-pending={shortcut.action.kind === "pending" ? "true" : undefined}
                className="phone-explore-tile"
                onClick={() => handleShortcut(shortcut)}
              >
                <span className="phone-explore-tile-icon" aria-hidden="true">
                  {shortcutIcon(shortcut.id)}
                </span>
                <span className="phone-explore-tile-label">{shortcut.label}</span>
                <span className="phone-explore-tile-sub">{subtitleOf(shortcut)}</span>
              </button>
            ))}
          </div>

          {pendingLabel !== null && (
            <div role="status" data-testid="explore-pending-notice" className="phone-explore-pending-banner">
              <span className="phone-explore-pending-text">{pendingLabel} · {EXPLORE_PENDING_TEXT}</span>
              <button
                type="button"
                className="phone-explore-card-action"
                onClick={() => setPendingLabel(null)}
              >
                닫기
              </button>
            </div>
          )}

          <ExploreRankingCard
            slice={activeSlice}
            onSliceChange={handleSliceChange}
            expanded={expanded}
            onToggleExpanded={() => setExpanded((prev) => !prev)}
            onOpenStock={onOpenStock}
          />

          <ExploreScreensCard onOpenScreener={openScreener} />
        </div>
      </div>
    </div>
  );
}
