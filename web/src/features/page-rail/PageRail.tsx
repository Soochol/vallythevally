import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useCommPanelStore } from "../../stores/commPanel";
import {
  BacktestIcon,
  BellIcon,
  ChatIcon,
  DocumentIcon,
  EtfIcon,
  HeatmapIcon,
  JournalIcon,
  MarketIcon,
  SlidersIcon,
  SymbolNoteIcon,
  WorkspaceIcon,
} from "../../ui/icons";
import { VenuePicker } from "../venue/VenuePicker";
import { formatBadgeCount } from "../community/badgeCount";
import { pathOfPage, type PageId } from "./pages";
import {
  railNavPagesFor,
  railPagePanelsFor,
  type RailNavPageId,
  type RailPagePanelId,
} from "./railModel";
import { ThemeToggle } from "./ThemeToggle";
import "./pageRail.css";

const NAV_ICONS = {
  workspace: WorkspaceIcon,
  market: MarketIcon,
  heatmap: HeatmapIcon,
  etf: EtfIcon,
  journal: JournalIcon,
  backtest: BacktestIcon,
  ops: SlidersIcon,
} as const satisfies Record<RailNavPageId, typeof WorkspaceIcon>;

const PANEL_ICONS = {
  symbol: SymbolNoteIcon,
} as const satisfies Record<RailPagePanelId, typeof SymbolNoteIcon>;

export function PageRail({ page }: { page: PageId }) {
  const railNavPages = railNavPagesFor(usePublicMode(), { operator: useIsOperator() });
  const pagePanels = railPagePanelsFor(page);
  const commOpen = useCommPanelStore((s) => s.open);
  const commTab = useCommPanelStore((s) => s.tab);
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const unreadNews = useCommPanelStore((s) => s.unreadNews);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleTab = useCommPanelStore((s) => s.toggleTab);

  const showChatBadge = !chatBadgeMuted && unreadChat > 0;
  const showNewsBadge = unreadNews > 0;

  return (
    <nav aria-label="옆 막대" className="page-rail ui-island phone:hidden">
      <div className="page-rail-group" data-group="pages">
        {railNavPages.map(({ id, path, label }) => {
          const Glyph = NAV_ICONS[id];
          return (
            <Link key={id} to={path} className="page-rail-item" aria-current={page === id ? "page" : undefined}>
              <Glyph size={19} />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>

      {pagePanels.length > 0 && (
        <>
          <div className="page-rail-sep" role="separator" />
          <div className="page-rail-group" data-group="page-panel">
            {pagePanels.map((item) => {
              const Glyph = PANEL_ICONS[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  className="page-rail-item"
                  aria-pressed={commOpen && commTab === item.commTab}
                  onClick={() => toggleTab(item.commTab)}
                >
                  <Glyph size={19} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="page-rail-group page-rail-common" data-group="common">
        <button
          type="button"
          className="page-rail-item"
          aria-pressed={commOpen && commTab === "chat"}
          onClick={() => toggleTab("chat")}
        >
          <ChatIcon size={19} />
          <span>채팅</span>
          {showChatBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadChat)}</span>}
        </button>
        <button
          type="button"
          className="page-rail-item"
          aria-pressed={commOpen && commTab === "news"}
          onClick={() => toggleTab("news")}
        >
          <BellIcon size={19} />
          <span>소식</span>
          {showNewsBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadNews)}</span>}
        </button>
        <Link to={pathOfPage("board")} className="page-rail-item" aria-current={page === "board" ? "page" : undefined}>
          <DocumentIcon size={19} />
          <span>게시판</span>
        </Link>
      </div>

      <div className="page-rail-sep" role="separator" />

      <div className="page-rail-group page-rail-settings" data-group="settings">
        <VenuePicker variant="rail" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
