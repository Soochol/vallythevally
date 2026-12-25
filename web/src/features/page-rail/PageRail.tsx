import { lazy, type ReactNode, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { type SideSheetTab, useCommPanelStore } from "../../stores/commPanel";
import { passVisitorGate } from "../../stores/visitorGate";
import { SlidersIcon } from "../../ui/icons";
import { WorkspaceRailButton } from "../overview/WorkspaceRailButton";
import { VenuePicker } from "../venue/VenuePicker";
import { formatBadgeCount } from "../community/badgeCount";
import { isPageShown, type PageId, pathOfPage } from "./pages";
import {
  railNavPagesFor,
  type RailNavPageId,
} from "./railModel";
import { useUnseenAlertCount } from "../price-alerts/AlertBell";
import {
  AlertsGlyph,
  BacktestGlyph,
  BoardGlyph,
  ChatGlyph,
  EtfGlyph,
  HeatmapGlyph,
  JournalGlyph,
  MarketGlyph,
  NewsGlyph,
  RequestsGlyph,
  WorkspaceGlyph,
} from "./railGlyphs";
import { ThemeToggle } from "./ThemeToggle";
import "./pageRail.css";

const NAV_ICONS = {
  home: MarketGlyph,
  workspace: WorkspaceGlyph,
  heatmap: HeatmapGlyph,
  etf: EtfGlyph,
  journal: JournalGlyph,
  backtest: BacktestGlyph,
  ops: SlidersIcon,
} as const satisfies Record<RailNavPageId, typeof SlidersIcon>;

const LazyOpsRailBadge = lazy(() => import("../ops/OpsRailBadge").then((m) => ({ default: m.OpsRailBadge })));

interface RailSheetItemProps {
  readonly tab: SideSheetTab;
  readonly page: PageId;
  readonly label: string;
  readonly unread?: number;
  readonly children: ReactNode;
}

function RailSheetItem({ tab, page, label, unread = 0, children }: RailSheetItemProps) {
  const pressed = useCommPanelStore((s) => s.open && s.tab === tab);
  const toggleTab = useCommPanelStore((s) => s.toggleTab);
  const content = (
    <>
      {children}
      <span className="sr-only">{label}</span>
      {unread > 0 && <span className="page-rail-badge num">{formatBadgeCount(unread)}</span>}
    </>
  );

  if (tab !== "news" && tab !== "alerts" && page === tab) {
    return (
      <Link to={pathOfPage(tab)} className="page-rail-item" title={label} data-hover-tooltip="icon" aria-current="page">
        {content}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className="page-rail-item"
      title={label}
      data-hover-tooltip="icon"
      aria-pressed={pressed}
      onClick={() => toggleTab(tab)}
    >
      {content}
    </button>
  );
}

export function PageRail({ page }: { page: PageId }) {
  const publicMode = usePublicMode();
  const isOperator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const railNavPages = railNavPagesFor(publicMode, { operator: isOperator, signedIn });
  const showRequests = isPageShown("requests", publicMode, { signedIn });
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const unreadByTab = useCommPanelStore((s) => s.unreadByTab);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleChat = useCommPanelStore((s) => s.toggleChat);

  const unseenAlerts = useUnseenAlertCount();
  const showChatBadge = !chatBadgeMuted && unreadByTab.chat > 0;

  return (
    <nav aria-label="옆 막대" className="page-rail ui-island phone:hidden">
      <div className="page-rail-group" data-group="pages">
        {railNavPages.map(({ id, path, label }) => {
          if (id === "workspace" && page === "workspace") return <WorkspaceRailButton key={id} />;
          const Glyph = NAV_ICONS[id];
          return (
            <Link
              key={id}
              to={path}
              className="page-rail-item"
              title={label}
              data-hover-tooltip="icon"
              aria-current={page === id ? "page" : undefined}
              onClick={(event) => {
                if (!passVisitorGate({ page: id })) event.preventDefault();
              }}
            >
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

      <div className="page-rail-group page-rail-common" data-group="common">
        <RailSheetItem tab="alerts" page={page} label="가격 알림" unread={unseenAlerts}>
          <AlertsGlyph />
        </RailSheetItem>
        <button
          type="button"
          className="page-rail-item"
          title="채팅"
          data-hover-tooltip="icon"
          aria-pressed={chatOpen}
          onClick={toggleChat}
        >
          <ChatGlyph />
          <span className="sr-only">채팅</span>
          {showChatBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadByTab.chat)}</span>}
        </button>
        <RailSheetItem tab="news" page={page} label="소식" unread={unreadByTab.news}>
          <NewsGlyph />
        </RailSheetItem>
        <RailSheetItem tab="board" page={page} label="게시판" unread={unreadByTab.board}>
          <BoardGlyph />
        </RailSheetItem>
        {showRequests && (
          <RailSheetItem tab="requests" page={page} label="요청사항">
            <RequestsGlyph />
          </RailSheetItem>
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
