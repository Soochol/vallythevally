import { useSelectionStore } from "../../stores/selection";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { FindButton } from "../topbar/FindButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { BrandLink } from "./BrandLink";
import { labelOfPage, type NonWorkspacePageId } from "./pages";

export function PageTopbar({ page }: { page: NonWorkspacePageId }) {
  const openSearch = useSelectionStore((s) => s.openSearch);

  return (
    <header
      role="toolbar"
      aria-label="사이트 메뉴"
      className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
    >
      <div className="page-topbar-start">
        <div className="topbar-zone" data-zone="app">
          <BrandLink />
          <MockBadge />
        </div>
        <span className="page-topbar-title">{labelOfPage(page)}</span>
      </div>
      <div className="page-topbar-end">
        <FindButton label="종목 찾기" onClick={() => openSearch("page")} />
        <TopbarClock />
        <ShellAlertButton variant="desktop" />
        <AccountMenuButton />
      </div>
    </header>
  );
}
