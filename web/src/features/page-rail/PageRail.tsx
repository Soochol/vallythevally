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
} from "../../ui/icons";
import { VenuePicker } from "../venue/VenuePicker";
import { chartRailPagesFor, type PageId } from "./pages";
import { ThemeToggle } from "./ThemeToggle";
import "./pageRail.css";

const ICONS = {
  market: MarketIcon,
  heatmap: HeatmapIcon,
  etf: EtfIcon,
  board: DocumentIcon,
  journal: JournalIcon,
  backtest: BacktestIcon,
  ops: SlidersIcon,
} as const;

function formatBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function PageRail({ page }: { page: PageId }) {
  const railPages = chartRailPagesFor(usePublicMode(), { operator: useIsOperator() });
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
        {railPages.map(({ id, path, label }) => {
          const Glyph = ICONS[id];
          return (
            <Link key={id} to={path} className="page-rail-item" aria-current={page === id ? "page" : undefined}>
              <Glyph size={19} />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>

      <div className="page-rail-sep" role="separator" />

      <div className="page-rail-group" data-group="panel">
        <button
          type="button"
          className="page-rail-item"
          aria-pressed={commOpen && commTab === "symbol"}
          onClick={() => toggleTab("symbol")}
        >
          <SymbolNoteIcon size={19} />
          <span>이 종목</span>
        </button>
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
      </div>

      <div className="page-rail-group page-rail-settings" data-group="settings">
        <div className="page-rail-sep" role="separator" />
        <VenuePicker variant="rail" />
        <ThemeToggle />
      </div>
    </nav>
  );
}
