import { useSelectionStore } from "../../stores/selection";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { AlertBell } from "../price-alerts/AlertBell";
import { FindButton } from "../topbar/FindButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { BrandLink } from "./BrandLink";
import { labelOfPage, type NonWorkspacePageId, showsPageRail } from "./pages";
import { SiteNav } from "./SiteNav";
import { TopbarSlot } from "./TopbarSlot";

export function PageTopbar({ page }: { page: NonWorkspacePageId }) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const navOnTop = !showsPageRail(page);
  const find = <FindButton label="종목 찾기" onClick={() => openSearch("page")} />;

  return (
    <header
      role="toolbar"
      aria-label="사이트 메뉴"
      data-nav={navOnTop ? "" : undefined}
      className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
    >
      <div className="page-topbar-start">
        <div className="topbar-zone" data-zone="app">
          <BrandLink />
          <MockBadge />
        </div>
        {navOnTop ? <TopbarSlot /> : <span className="page-topbar-title">{labelOfPage(page)}</span>}
      </div>
      {navOnTop && (
        <div className="page-topbar-center">
          {find}
          <SiteNav page={page} />
        </div>
      )}
      <div className="page-topbar-end">
        {!navOnTop && find}
        <TopbarClock />
        <AlertBell />
        <ShellAlertButton variant="desktop" />
        <AccountMenuButton siteControls={navOnTop} />
      </div>
    </header>
  );
}
