import { entryOfView, MARKET_VIEWS, sectionDomId, sectionOf } from "../market-page/marketSections";
import { scrollBehavior, scrollToView } from "../market-page/useMarketScroll";
import { NavMenu } from "./NavMenu";
import { NavPageItem } from "./NavPageItem";
import type { RailNavPage } from "./railModel";

const shownViews = () => MARKET_VIEWS.filter((view) => document.getElementById(sectionDomId(entryOfView(view))) !== null);

export function MarketMenu({ pages }: { readonly pages: readonly RailNavPage[] }) {
  return (
    <NavMenu label="시장" current>
      {(close) => {
        const views = shownViews();
        return (
          <div className="market-menu">
            {(pages.length > 1 || views.length === 0) && (
              <div role="group" aria-label="페이지" className="market-menu-pages">
                {pages.map((page) => <NavPageItem key={page.id} page={page} current={page.id === "home"} onDone={close} />)}
              </div>
            )}
            {views.length > 0 && (
              <div role="group" aria-label="시장 구획" className="market-menu-views">
                {views.map((view) => (
                  <button key={view} type="button" role="menuitem" className="site-nav-pop-item" onClick={() => { close(); scrollToView(view, scrollBehavior()); }}>
                    {sectionOf(entryOfView(view)).title}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      }}
    </NavMenu>
  );
}
