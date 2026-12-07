import { Link } from "react-router";
import { AccumulateIcon, BacktestIcon, EtfIcon, HeatmapIcon, JournalIcon, MarketIcon, SlidersIcon, WorkspaceIcon } from "../icons";
import { usePublicMode } from "../../public-mode/serverMode";
import { useIsOperator } from "../../public-mode/session";
import { railPagesFor, type PageId } from "./pages";
import "./pageRail.css";

const ICONS = { workspace: WorkspaceIcon, market: MarketIcon, heatmap: HeatmapIcon, etf: EtfIcon, journal: JournalIcon, backtest: BacktestIcon, accumulate: AccumulateIcon, ops: SlidersIcon } as const;

export function PageRail({ page }: { page: PageId }) {
  const railPages = railPagesFor(usePublicMode(), { operator: useIsOperator() });
  return (
    <nav aria-label="페이지 메뉴" className="page-rail ui-island phone:hidden">
      {railPages.map(({ id, path, label }) => {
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
