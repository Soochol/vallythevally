import { lazy, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { passVisitorGate } from "../../stores/visitorGate";
import { SlidersIcon } from "../../ui/icons";
import { WorkspaceRailButton } from "../overview/WorkspaceRailButton";
import { VenuePicker } from "../venue/VenuePicker";
import { formatBadgeCount } from "../community/badgeCount";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { CodeRailButton } from "./CodeRailButton";
import type { PageId } from "./pages";
import {
  railNavPagesFor,
  type RailNavPageId,
} from "./railModel";
import {
  BacktestGlyph,
  BoardGlyph,
  ChatGlyph,
  EtfGlyph,
  HeatmapGlyph,
  JournalGlyph,
  MarketGlyph,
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
  board: BoardGlyph,
  requests: RequestsGlyph,
  ops: SlidersIcon,
} as const satisfies Record<RailNavPageId, typeof SlidersIcon>;

const LazyOpsRailBadge = lazy(() => import("../ops/OpsRailBadge").then((m) => ({ default: m.OpsRailBadge })));

export function PageRail({ page }: { page: PageId }) {
  const publicMode = usePublicMode();
  const isOperator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const railNavPages = railNavPagesFor(publicMode, { operator: isOperator, signedIn });
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleChat = useCommPanelStore((s) => s.toggleChat);

  const showChatBadge = !chatBadgeMuted && unreadChat > 0;
  const called = useUnseenCallIds().length > 0 && !chatOpen;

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
              data-opens-chart={id === "workspace" ? "hover" : undefined}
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
        {page === "workspace" && <CodeRailButton />}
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
          {showChatBadge && <span className="page-rail-badge num">{formatBadgeCount(unreadChat)}</span>}
          {called && <CallMark />}
        </button>
      </div>

      <div className="page-rail-sep" role="separator" />

      <div className="page-rail-group page-rail-settings" data-group="settings">
        <VenuePicker variant="rail" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
