import { Fragment } from "react";
import { Link } from "react-router";
import { NavMenu } from "./NavMenu";
import { NavPageItem } from "./NavPageItem";
import { JOURNAL_ANALYTICS_PATH } from "./pages";
import type { RailNavPage } from "./railModel";

export function TradingMenu({ pages }: { readonly pages: readonly RailNavPage[] }) {
  return (
    <NavMenu label="매매">
      {(close) =>
        pages.map((page) => (
          <Fragment key={page.id}>
            <NavPageItem page={page} onDone={close} />
            {page.id === "journal" && (
              <Link to={JOURNAL_ANALYTICS_PATH} role="menuitem" className="site-nav-pop-item" data-nested="" onClick={close}>
                수익 분석
              </Link>
            )}
          </Fragment>
        ))
      }
    </NavMenu>
  );
}
