import { Link } from "react-router";
import { AccumulateIcon, BacktestIcon, EtfIcon, HeatmapIcon, JournalIcon, MarketIcon, WorkspaceIcon } from "../icons";
import { RAIL_PAGES, type PageId } from "./pages";
import "./pageRail.css";

const ICONS = { workspace: WorkspaceIcon, market: MarketIcon, heatmap: HeatmapIcon, etf: EtfIcon, journal: JournalIcon, backtest: BacktestIcon, accumulate: AccumulateIcon } as const;

export function PageRail({ page }: { page: PageId }) {
  return (
    <nav aria-label="페이지 메뉴" className="page-rail ui-island phone:hidden">
      {RAIL_PAGES.map(({ id, path, label }) => {
        const Glyph = ICONS[id];
        return (
          <Link key={id} to={path} className="page-rail-item" aria-current={page === id ? "page" : undefined}>
            <Glyph size={19} />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
