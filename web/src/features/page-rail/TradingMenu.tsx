import { Fragment } from "react";
import { Link } from "react-router";
import { NavMenu } from "./NavMenu";
import { NavPageItem } from "./NavPageItem";
import { JOURNAL_ANALYTICS_PATH, JOURNAL_REVIEW_PATH } from "./pages";
import type { RailNavPage } from "./railModel";

const JOURNAL_PLACES = [
  { path: JOURNAL_REVIEW_PATH, label: "복기 분석" },
  { path: JOURNAL_ANALYTICS_PATH, label: "수익 분석" },
] as const;

export function TradingMenu({ pages }: { readonly pages: readonly RailNavPage[] }) {
  return (
    <NavMenu label="매매">
      {(close) =>
        pages.map((page) => (
          <Fragment key={page.id}>
            <NavPageItem page={page} onDone={close} />
            {page.id === "journal" && JOURNAL_PLACES.map(({ path, label }) => (
              <Link key={path} to={path} role="menuitem" className="site-nav-pop-item" data-nested="" onClick={close}>
                {label}
              </Link>
            ))}
          </Fragment>
        ))
      }
    </NavMenu>
  );
}
