import { lazy, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useCommPanelStore } from "../../stores/commPanel";
import { passVisitorGate } from "../../stores/visitorGate";
import { WorkspaceRailButton } from "../overview/WorkspaceRailButton";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { VenuePicker } from "../venue/VenuePicker";
import { formatBadgeCount } from "../community/badgeCount";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { CodeRailButton } from "./CodeRailButton";
import type { PageId } from "./pages";
import { ChatGlyph, NAV_GLYPHS } from "./railGlyphs";
import { railNavFor, type RailNavPage } from "./railModel";
import { ThemeToggle } from "./ThemeToggle";
import { useNavVisibility } from "./useNavVisibility";
import "./pageRail.css";

const LazyOpsRailBadge = lazy(() => import("../ops/OpsRailBadge").then((m) => ({ default: m.OpsRailBadge })));

function RailPageLink({ page: { id, path, label }, current }: { readonly page: RailNavPage; readonly current: boolean }) {
  const Glyph = NAV_GLYPHS[id];
  return (
    <Link
      to={path}
      className="page-rail-item"
      title={label}
      data-hover-tooltip="icon"
      data-opens-chart={id === "workspace" ? "hover" : undefined}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (!passVisitorGate({ page: id })) event.preventDefault();
      }}
    >
      <Glyph />
      <span className="sr-only">{label}</span>
      {id === "ops" && (
        <Suspense fallback={null}>
          <LazyOpsRailBadge />
        </Suspense>
      )}
    </Link>
  );
}

function ChatRailButton() {
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleChat = useCommPanelStore((s) => s.toggleChat);
  const called = useUnseenCallIds().length > 0 && !chatOpen;
  return (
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
      {!chatBadgeMuted && unreadChat > 0 && <span className="page-rail-badge num">{formatBadgeCount(unreadChat)}</span>}
      {called && <CallMark />}
    </button>
  );
}

const currentItem = (rail: HTMLElement) => rail.querySelector<HTMLElement>(".page-rail-item[aria-current=page]");

export function PageRail({ page }: { page: PageId }) {
  const { box, plate } = useSlidingPlate<HTMLElement>("y", currentItem);
  const visibility = useNavVisibility();
  const { work, community } = railNavFor(usePublicMode(), visibility);
  const pageLink = (entry: RailNavPage) =>
    entry.id === "workspace" && page === "workspace" ? <WorkspaceRailButton key={entry.id} /> : <RailPageLink key={entry.id} page={entry} current={page === entry.id} />;

  const pageGroup = (group: readonly RailNavPage[]) => <div key={group[0]!.id} className="page-rail-group">{group.map(pageLink)}</div>;
  const isOpsGroup = (group: readonly RailNavPage[]) => group[0]!.id === "ops";

  return (
    <nav ref={box} aria-label="옆 막대" className="page-rail ui-island phone:hidden">
      <span ref={plate} className="page-rail-plate" aria-hidden="true" />
      <div className="page-rail-pages" data-group="pages">
        {work.filter((group) => !isOpsGroup(group)).map(pageGroup)}
        {(page === "workspace" || page === "backtest") && <div className="page-rail-group"><CodeRailButton page={page} /></div>}
        {work.filter(isOpsGroup).map(pageGroup)}
      </div>

      <div className="page-rail-group page-rail-common" data-group="common">
        {community.map(pageLink)}
        {visibility.visitorAccess === undefined && <ChatRailButton />}
      </div>

      <div className="page-rail-sep" role="separator" />

      <div className="page-rail-group page-rail-settings" data-group="settings">
        <VenuePicker variant="rail" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
