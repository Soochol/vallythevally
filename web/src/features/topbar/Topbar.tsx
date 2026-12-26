import { lazy, Suspense } from "react";
import { BrandLink } from "../page-rail/BrandLink";
import { MockBadge } from "./MockBadge";
import { useIsVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { AlertBell } from "../alert-center/AlertBell";
import { FindButton } from "./FindButton";
import { TopbarClock } from "./TopbarClock";

const VisitorLoginButton = lazy(() => import("../visitor/VisitorLoginButton").then((module) => ({ default: module.VisitorLoginButton })));

export function Topbar() {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const visitor = useIsVisitor();

  return (
    <header
      role="toolbar"
      aria-label="차트 도구 막대"
      className="desktop-topbar ui-island relative z-20 mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
    >
      <div className="topbar-zone" data-zone="app">
        <BrandLink />
        <MockBadge />
      </div>
      <div className="topbar-search-slot">
        <FindButton label="종목·창·지표 찾기" name="종목·창·지표·명령 찾기" onClick={() => openSearch()} />
        <TopbarClock />
        <ShellAlertButton variant="desktop" />
      </div>
      <div className="topbar-zone" data-zone="workspace">
        <AlertBell />
        {visitor ? (
          <Suspense fallback={null}>
            <VisitorLoginButton />
          </Suspense>
        ) : (
          <AccountMenuButton />
        )}
      </div>
    </header>
  );
}
