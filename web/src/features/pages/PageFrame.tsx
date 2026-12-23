import type { ReactNode } from "react";
import { useSymbolInfo } from "../../api/queries";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useUiStore } from "../../stores/ui";
import { FreshnessDisplay, type FreshnessSource, useFreshnessView } from "./Freshness";
import { useSendSymbol } from "./sendSymbol";
import "./pageFrame.css";

interface PageFrameProps {
  title: string;
  titleDisplay?: "visible" | "sr-only";
  freshness?: FreshnessSource;
  titleAside?: ReactNode;
  actions?: ReactNode;
  fullWidth?: boolean;
  bleed?: boolean;
  children: ReactNode;
}

const WIDE_TOPBAR_QUERY = "(width >= 80rem) and (not ((height < 30rem) and (pointer: coarse)))";

export function PageFrame({ title, titleDisplay = "visible", freshness, titleAside, actions, fullWidth = false, bleed = false, children }: PageFrameProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const inlineFreshness = useMediaQuery(WIDE_TOPBAR_QUERY);
  const freshnessView = useFreshnessView(freshness);
  const status = freshnessView !== null ? <FreshnessDisplay view={freshnessView} /> : null;
  const showHeaderBar = titleDisplay === "visible" || Boolean(actions) || (inlineFreshness && status !== null);
  return (
    <div className="page-frame" data-full-width={fullWidth ? "" : undefined} data-bleed={bleed ? "" : undefined}>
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
    </div>
  );
}

function RecentSymbolButton({ code }: { code: string }) {
  const send = useSendSymbol();
  const info = useSymbolInfo(code).data;
  return <button type="button" className="page-preparing-symbol" onClick={() => send(info ?? { code })}>{info?.name ?? code}</button>;
}

export function PagePreparing() {
  const recent = useUiStore((s) => s.prefs.recentSymbols);
  return (
    <div className="page-preparing">
      <strong>준비 중입니다</strong>
      <span role="status">이 페이지는 아직 만들어지는 중입니다.</span>
      {recent.length > 0 && (
        <div role="group" aria-label="최근 본 종목을 연동 차트로 보내기" className="page-preparing-recent">
          {recent.map((code) => <RecentSymbolButton key={code} code={code} />)}
        </div>
      )}
    </div>
  );
}
