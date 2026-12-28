import type { ReactNode } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { FreshnessDisplay, type FreshnessSource, useFreshnessView } from "./Freshness";
import { PageDrop } from "./PageDrop";
import "./pageFrame.css";

interface PageFrameProps {
  title: string;
  titleDisplay?: "visible" | "sr-only";
  freshness?: FreshnessSource;
  titleAside?: ReactNode;
  actions?: ReactNode;
  fullWidth?: boolean;
  bleed?: boolean;
  drop?: boolean;
  children: ReactNode;
}

const WIDE_TOPBAR_QUERY = "(width >= 80rem) and (not ((height < 30rem) and (pointer: coarse)))";

export function PageFrame({ title, titleDisplay = "visible", freshness, titleAside, actions, fullWidth = false, bleed = false, drop = false, children }: PageFrameProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const inlineFreshness = useMediaQuery(WIDE_TOPBAR_QUERY);
  const freshnessView = useFreshnessView(freshness);
  const status = freshnessView !== null ? <FreshnessDisplay view={freshnessView} /> : null;
  const showHeaderBar = titleDisplay === "visible" || Boolean(actions) || (inlineFreshness && status !== null);
  const content = (
    <>
      {desktop ? (
        <>
          {titleDisplay === "sr-only" && <h1 className="sr-only">{title}</h1>}
          {showHeaderBar && (
            <header className="page-frame-bar">
              {titleDisplay === "visible" && <h1 className="page-frame-title">{title}</h1>}
              {titleAside}
              {inlineFreshness && status}
              <div className="page-frame-spacer" />
              {actions}
            </header>
          )}
          {!inlineFreshness && status && <div className="page-frame-status-strip">{status}</div>}
        </>
      ) : (
        <>
          {actions && <div className="page-frame-actions">{actions}</div>}
          {status}
        </>
      )}
      <div className="page-frame-body">{children}</div>
    </>
  );
  return (
    <div className="page-frame" data-full-width={fullWidth ? "" : undefined} data-bleed={bleed ? "" : undefined} data-page-drop={drop ? "" : undefined}>
      {drop ? <PageDrop>{content}</PageDrop> : content}
    </div>
  );
}
