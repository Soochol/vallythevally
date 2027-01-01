import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { CommunityMenu } from "./CommunityMenu";
import { MarketMenu } from "./MarketMenu";
import { navPagesOf, railNavFor, type RailNavPageId } from "./railModel";
import { TradingMenu } from "./TradingMenu";
import { useNavVisibility } from "./useNavVisibility";

export function SiteNav() {
  const pages = navPagesOf(railNavFor(usePublicMode(), useNavVisibility()));
  const pick = (...ids: readonly RailNavPageId[]) => pages.filter((page) => ids.includes(page.id));
  const [chart] = pick("workspace");
  const trading = pick("journal", "backtest");
  const community = pick("board", "requests");
  if (pages.length < 2) return null;
  return (
    <nav aria-label="상단 메뉴" className="site-nav">
      <MarketMenu pages={pick("home", "brief", "calendar", "heatmap", "etf")} />
      {chart && <Link to={chart.path} className="site-nav-item" data-opens-chart="hover">{chart.label}</Link>}
      {trading.length > 0 && <TradingMenu pages={trading} />}
      {community.length > 0 && <CommunityMenu pages={community} />}
    </nav>
  );
}
