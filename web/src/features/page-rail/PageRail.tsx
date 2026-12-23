import { lazy, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import {
  BacktestIcon,
  BellIcon,
  ChatIcon,
  EtfIcon,
  HeatmapIcon,
  HomeIcon,
  JournalIcon,
  ListIcon,
  MailIcon,
  MarketIcon,
  SlidersIcon,
  SymbolTagIcon,
  WorkspaceIcon,
} from "../../ui/icons";
import { VenuePicker } from "../venue/VenuePicker";
import { formatBadgeCount } from "../community/badgeCount";
import { isPageShown, type PageId } from "./pages";
import {
  railNavPagesFor,
  railPagePanelsFor,
  type RailNavPageId,
  type RailPagePanelId,
} from "./railModel";
import { ThemeToggle } from "./ThemeToggle";
import "./pageRail.css";

const NAV_ICONS = {
  home: HomeIcon,
  workspace: WorkspaceIcon,
  market: MarketIcon,
  heatmap: HeatmapIcon,
  etf: EtfIcon,
  journal: JournalIcon,
  backtest: BacktestIcon,
  ops: SlidersIcon,
} as const satisfies Record<RailNavPageId, typeof WorkspaceIcon>;

const PANEL_ICONS = {
  symbol: SymbolTagIcon,
} as const satisfies Record<RailPagePanelId, typeof SymbolTagIcon>;

const LazyOpsRailBadge = lazy(() => import("../ops/OpsRailBadge").then((m) => ({ default: m.OpsRailBadge })));

export function PageRail({ page }: { page: PageId }) {
  const publicMode = usePublicMode();
  const isOperator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const railNavPages = railNavPagesFor(publicMode, { operator: isOperator, signedIn });
  const showRequestsLink = isPageShown("requests", publicMode, { signedIn });
  const pagePanels = railPagePanelsFor(page);
  const commOpen = useCommPanelStore((s) => s.open);
  const commTab = useCommPanelStore((s) => s.tab);
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const unreadByTab = useCommPanelStore((s) => s.unreadByTab);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleTab = useCommPanelStore((s) => s.toggleTab);
  const toggleChat = useCommPanelStore((s) => s.toggleChat);

  const showChatBadge = !chatBadgeMuted && unreadByTab.chat > 0;
  const showNewsBadge = unreadByTab.news > 0;
  const showBoardBadge = unreadByTab.board > 0;

  return (
    <nav aria-label="옆 막대" className="page-rail ui-island phone:hidden">
      <div className="page-rail-group" data-group="pages">
        {railNavPages.map(({ id, path, label }) => {
          const Glyph = NAV_ICONS[id];
          return (
            <Link key={id} to={path} className="page-rail-item" title={label} data-hover-tooltip="icon" aria-current={page === id ? "page" : undefined}>
              <Glyph size={20} />
              <span className="sr-only">{label}</span>
              {id === "ops" && publicMode && isOperator && (
                <Suspense fallback={null}>
                  <LazyOpsRailBadge />
                </Suspense>
              )}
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
              const count = unreadByTab[item.commTab];
              return (
                <button
                  key={item.id}
                  type="button"
                  className="page-rail-item"
                  title={item.label}
                  data-hover-tooltip="icon"
                  aria-pressed={commOpen && commTab === item.commTab}
                  onClick={() => toggleTab(item.commTab)}
                >
                  <Glyph size={20} />
                  <span className="sr-only">{item.label}</span>
                  {count > 0 && <span className="page-rail-badge num">{formatBadgeCount(count)}</span>}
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
          title="채팅"
          data-hover-tooltip="icon"
          aria-pressed={chatOpen}
          onClick={toggleChat}
        >
          <ChatIcon size={20} />
          <span className="sr-only">채팅</span>
          {showChatBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadByTab.chat)}</span>}
        </button>
        <button
          type="button"
          className="page-rail-item"
          title="소식"
          data-hover-tooltip="icon"
          aria-pressed={commOpen && commTab === "news"}
          onClick={() => toggleTab("news")}
        >
          <BellIcon size={20} />
          <span className="sr-only">소식</span>
          {showNewsBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadByTab.news)}</span>}
        </button>
        <button
          type="button"
          className="page-rail-item"
          title="게시판"
          data-hover-tooltip="icon"
          aria-current={page === "board" ? "page" : undefined}
          aria-pressed={commOpen && commTab === "board"}
          onClick={() => toggleTab("board")}
        >
          <ListIcon size={20} />
          <span className="sr-only">게시판</span>
          {showBoardBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadByTab.board)}</span>}
        </button>
        {showRequestsLink && (
          <Link
            to="/requests"
            className="page-rail-item"
            title="요청사항"
            data-hover-tooltip="icon"
            aria-current={page === "requests" ? "page" : undefined}
          >
            <MailIcon size={20} />
            <span className="sr-only">요청사항</span>
          </Link>
        )}
      </div>

      <div className="page-rail-sep" role="separator" />

      <div className="page-rail-group page-rail-settings" data-group="settings">
        <VenuePicker variant="rail" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
