import { BrandLink } from "../page-rail/BrandLink";
import { MinuteMenu } from "./MinuteMenu";
import { MockBadge } from "./MockBadge";
import { keyCapsLabel, keyTitle, periodActionId, searchTitle } from "../../lib/hotkeys";
import { useSymbolInfo } from "../../api/queries";
import { PERIOD_LABEL, PERIODS, symbolSub } from "../../lib/symbol";
import { hoverTopbarEnter } from "../../stores/chartHover";
import { useCell, useLayoutStore } from "../../stores/layout";
import { usePeriodTargetCellId, useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { SearchIcon } from "../icons";
import { WorkspaceMenu } from "../layouts/WorkspaceMenu";
import { VenuePicker } from "../venue/VenuePicker";
import { AddWindowMenu } from "../workspace/AddWindowMenu";
import { OpenWindowsMenu } from "../workspace/OpenWindowsMenu";
import { ReplayMorph, useReplayToolbarMode } from "../book-replay/ReplayMorph";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { TopbarClock } from "./TopbarClock";

export function Topbar() {
  const cellId = useSelectionStore((s) => s.activeCell);
  const periodCellId = usePeriodTargetCellId();
  const openSearch = useSelectionStore((s) => s.openSearch);
  const cell = useCell(cellId);
  const periodCell = useCell(periodCellId);
  const info = useSymbolInfo(cell.symbol).data;
  const name = info?.name ?? cell.symbol;
  const { setPeriod } = useLayoutStore.getState();
  const keys = useActionKeys();

  const replayMode = useReplayToolbarMode();
  const replayExpanded = replayMode === "explore" || replayMode === "tick";

  return (
    <header
      role="toolbar"
      aria-label="차트 도구 막대"
      className="desktop-topbar ui-island relative z-20 mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
      onPointerEnter={(event) => { if (event.pointerType !== "touch") hoverTopbarEnter(event.clientY); }}
    >
      <div className="topbar-zone" data-zone="app">
        <BrandLink />
        <MockBadge />
        <VenuePicker variant="desktop" />
      </div>
      <span className="tb-sep" />
      <div className="topbar-zone" data-zone="cell">
        <div role="group" aria-label="봉 주기" className="ui-seg">
          <MinuteMenu value={periodCell.period} onChange={(period) => setPeriod(periodCellId, period)} />
          {PERIODS.filter((p) => !p.endsWith("m")).map((p) => (
            <button key={p} type="button" className="ui-seg-item" aria-pressed={periodCell.period === p}
              title={keyTitle(PERIOD_LABEL[p], keys, periodActionId(p))} onClick={() => setPeriod(periodCellId, p)}>{PERIOD_LABEL[p]}</button>
          ))}
        </div>
      </div>
      <div className="topbar-search-slot" data-replay={replayMode ?? undefined}>
        <ReplayMorph mode={replayMode} />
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
            <b title={name}>{name}</b>
            <span>{symbolSub(cell.symbol, info)}</span>
          </span>
          <span className="shell-search-hint">종목·지표·명령 찾기</span>
          {keys.search?.slice(0, 2).map((key) => <kbd key={key}>{keyCapsLabel(key)}</kbd>)}
        </button>
        <TopbarClock hidden={replayExpanded} />
      </div>
      <div className="topbar-zone" data-zone="workspace">
        <div role="group" aria-label="작업영역" className="ws-cluster">
          <WorkspaceMenu />
          <OpenWindowsMenu />
          <AddWindowMenu />
        </div>
        <span className="tb-sep" />
        <AccountMenuButton />
      </div>
    </header>
  );
}
