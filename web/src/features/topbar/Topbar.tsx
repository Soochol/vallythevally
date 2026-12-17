import { BrandLink } from "../page-rail/BrandLink";
import { MockBadge } from "./MockBadge";
import { keyCapsLabel, searchTitle } from "../../lib/hotkeys";
import { useSymbolInfo } from "../../api/queries";
import { symbolSub } from "../../lib/symbol";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { SearchIcon } from "../../ui/icons";
import { WorkspaceMenu } from "../layouts/WorkspaceMenu";
import { VenuePicker } from "../venue/VenuePicker";
import { AddWindowMenu } from "../workspace/AddWindowMenu";
import { OpenWindowsMenu } from "../workspace/OpenWindowsMenu";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { CompanyMark } from "../list/SymbolMark";
import { TopbarClock } from "./TopbarClock";

export function Topbar() {
  const cellId = useSelectionStore((s) => s.activeCell);
  const openSearch = useSelectionStore((s) => s.openSearch);
  const cell = useCell(cellId);
  const info = useSymbolInfo(cell.symbol).data;
  const name = info?.name ?? cell.symbol;
  const keys = useActionKeys();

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
      <div className="topbar-zone" data-zone="cell">
        <VenuePicker variant="desktop" />
      </div>
      <div className="topbar-search-slot">
        <button
          type="button"
          className="shell-search"
          aria-haspopup="dialog"
          aria-label="종목·지표·명령 찾기"
          title={searchTitle(keys)}
          onClick={() => openSearch()}
        >
          <SearchIcon size={14} />
          <span className="shell-search-symbol">
            <CompanyMark code={cell.symbol} name={name} size="name" />
            <b title={name}>{name}</b>
            <span>{symbolSub(cell.symbol, info)}</span>
          </span>
          <span className="shell-search-hint">종목·지표·명령 찾기</span>
          {keys.search?.slice(0, 2).map((key) => <kbd key={key}>{keyCapsLabel(key)}</kbd>)}
        </button>
        <TopbarClock />
        <ShellAlertButton variant="desktop" />
      </div>
      <div className="topbar-zone" data-zone="workspace">
        <div role="group" aria-label="작업영역" className="ws-cluster">
          <WorkspaceMenu />
          <OpenWindowsMenu />
          <AddWindowMenu />
        </div>
        <AccountMenuButton />
      </div>
    </header>
  );
}
