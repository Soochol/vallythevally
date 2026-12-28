import { useSelectionStore } from "../../stores/selection";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarTools } from "../topbar/TopbarTools";
import { BrandLink } from "./BrandLink";
import { labelOfPage, type NonWorkspacePageId } from "./pages";
import { SiteNav } from "./SiteNav";
import { TopbarSlot } from "./TopbarSlot";

export function PageTopbar({ page }: { page: NonWorkspacePageId }) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const navOnTop = page === "home";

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
        {navOnTop ? <SiteNav /> : <span className="page-topbar-title">{labelOfPage(page)}</span>}
      </div>
      <TopbarTools lead={navOnTop && <TopbarSlot />} onFind={() => openSearch("page")} account={<AccountMenuButton />} />
    </header>
  );
}
