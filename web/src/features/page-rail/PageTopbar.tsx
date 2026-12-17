import { keyCapsLabel, searchTitle } from "../../lib/hotkeys";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { SearchIcon } from "../../ui/icons";
import { setPageSlot } from "../pages/pageSlot";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { BrandLink } from "./BrandLink";

export function PageTopbar() {
  const keys = useActionKeys();
  const openSearch = useSelectionStore((s) => s.openSearch);
  return (
    <header role="toolbar" aria-label="페이지 도구 막대" className="desktop-topbar page-topbar ui-island relative z-20 mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden">
      <div className="page-topbar-start">
        <div className="topbar-zone" data-zone="app">
          <BrandLink />
          <MockBadge />
        </div>
        <div ref={setPageSlot} className="page-topbar-slot" />
      </div>
      <div className="page-topbar-center">
        <button type="button" className="shell-search page-find" aria-haspopup="dialog" aria-label="종목 찾기" title={searchTitle(keys)} onClick={() => openSearch("page")}>
          <SearchIcon size={14} />
          <span className="page-find-label">종목 찾기</span>
          {keys.search?.slice(0, 1).map((key) => <kbd key={key}>{keyCapsLabel(key)}</kbd>)}
        </button>
        <TopbarClock />
      </div>
      <div className="page-topbar-end">
        <ShellAlertButton variant="desktop" />
        <AccountMenuButton />
      </div>
    </header>
  );
}
