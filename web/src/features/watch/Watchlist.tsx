import { useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { MAX_WATCH_GROUPS, watchExtraColumns } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { placeWatchGroups, type WatchPlacement } from "../../layout/windows/watchGrid";
import { densitySpec } from "../../persist/density";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useDensity, useUiStore } from "../../stores/ui";
import { useWatchlist } from "../../stores/watchlist";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { PlusIcon } from "../../ui/icons";
import { useBeforeConnect } from "../status/beforeConnect";
import { type GroupNaming, startGroup } from "./groupActions";
import { openWatchSearch } from "./openWatchSearch";
import { useWatchFit } from "./useWatchFit";
import { WatchArrayControls } from "./WatchArrayControls";
import { WatchBoard } from "./WatchBoard";
import { watchBoardMetrics } from "./watchBoardLayout";
import { WatchColumnPicker } from "./WatchColumnPicker";
import { placeNewWatchGroup, useWatchGrid } from "./watchGridActions";

const ADD_BUTTON = "btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 text-[length:var(--ctrl-fs-s)] phone:h-11 phone:px-3";

export function WatchPanel({ id }: { id: WindowId }) {
  const [naming, onNaming] = useState<string | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const list = useWatchlist();
  const grid = useWatchGrid(id);
  const preferred = useUiStore((s) => s.prefs.watchColumns);
  const chosen = useMemo(() => watchExtraColumns(preferred), [preferred]);
  const spec = densitySpec(useDensity());
  const cap = useWatchlistSymbolCap();
  const fit = useWatchFit(probe, chosen, spec);
  const metrics = watchBoardMetrics(spec, fit.scrollbarPx, chosen.length > 0);
  const placement = useMemo(() => placeWatchGroups(grid, list.groups.map((group) => group.id)), [grid, list.groups]);
  const nameNewGroup = (groupId: string | null) => {
    if (groupId !== null) placeNewWatchGroup(id, list.id, groupId, null);
    onNaming(groupId);
  };
  return (
    <aside aria-label="관심종목" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WatchHead list={list} placement={placement} onNaming={nameNewGroup}>
        <WatchArrayControls window={id} list={list} grid={grid} placement={placement} metrics={metrics} board={board} />
        <WatchColumnPicker hidden={fit.hidden} />
      </WatchHead>
      {cap !== null && list.symbols.length > cap && (
        <div role="status" data-testid="watchlist-over-cap" className="flex-none border-b border-line-subtle bg-[var(--warning-soft)] px-[var(--win-pad-x)] py-1 text-xs text-warning">
          {watchlistOverCapNotice(cap)}
        </div>
      )}
      <WatchBoard
        sender={id}
        list={list}
        shape={grid}
        placement={placement}
        naming={naming}
        onNaming={onNaming}
        fit={fit}
        metrics={metrics}
        boardRef={board}
        probeRef={probe}
      />
    </aside>
  );
}

function WatchHead({ list, placement, children, onNaming }: { list: Watchlist; placement: WatchPlacement; children: React.ReactNode; onNaming: GroupNaming["onNaming"] }) {
  const offline = useBeforeConnect() !== null;
  const cap = useWatchlistSymbolCap();
  const shownGroups = placement.flat();
  const shownSymbols = new Set(list.groups.filter((group) => shownGroups.includes(group.id)).flatMap((group) => group.symbols)).size;
  return (
    <div className="flex h-[var(--win-head-h)] flex-none items-center gap-[var(--ctrl-gap-s)] pl-[var(--win-pad-x)] pr-[var(--win-gap)] phone:h-[52px]">
      <h2 className="sr-only">관심종목</h2>
      {cap === null ? (
        <span className="flex-none text-[length:var(--ctrl-fs-s)] text-text-3">{shownSymbols}종목</span>
      ) : (
        <span data-testid="watchlist-cap" className={`flex-none text-[length:var(--ctrl-fs-s)] ${list.symbols.length >= cap ? "text-warning" : "text-text-3"}`}>
          {list.symbols.length} / {cap}종목
        </span>
      )}
      {offline && <span className="min-w-0 shrink-[8] truncate pl-2 text-[length:var(--ctrl-fs-sub)] text-text-3">저장된 목록 · 시세 없음</span>}
      <span className="flex-1" />
      {children}
      <button type="button" className={ADD_BUTTON} title="새 그룹 만들기" aria-label="관심종목 그룹 더하기" disabled={list.groups.length >= MAX_WATCH_GROUPS} onClick={() => startGroup(list, onNaming)}>
        <span className="text-accent"><PlusIcon size={14} /></span>
        그룹
      </button>
      <button type="button" className={ADD_BUTTON} title="관심종목에 넣기 (종목 검색)" aria-label="관심종목에 넣기" aria-haspopup="dialog" onClick={() => openWatchSearch(list, shownGroups)}>
        <span className="text-accent"><PlusIcon size={14} /></span>
        종목
      </button>
    </div>
  );
}
