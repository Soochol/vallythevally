import { useWindowHeadSlot, WindowHeadOr } from "../workspace/windowHeadSlot";
import { type ReactNode, useCallback, useMemo, useRef } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { allWatchlistSymbols, watchExtraColumns } from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { visibleCellSlots } from "../../layout/windows/watchGrid";
import { densitySpec } from "../../persist/density";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { usePeeked } from "../../stores/settingsPeek";
import { useDensity, useUiStore } from "../../stores/ui";
import { listById, useWatchlists } from "../../stores/watchlist";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { PlusIcon } from "../../ui/icons";
import { useBeforeConnect } from "../status/beforeConnect";
import { openWatchSearch } from "./openWatchSearch";
import { useWatchFit } from "./useWatchFit";
import { WatchArrayControls } from "./WatchArrayControls";
import { WatchBoard } from "./WatchBoard";
import { watchBoardMetrics } from "./watchBoardLayout";
import { WatchColumnPicker } from "./WatchColumnPicker";
import { useWatchGrid } from "./watchGridActions";
import { WatchViewSwitch } from "./WatchViewSwitch";
import { WatchListPicker, type WatchListPickerHandle } from "./WatchListPicker";

const VIEW_WORDS_WIDTH = 460;
const BUTTON_WORDS_WIDTH = 380;
const ADD_BUTTON = "btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 text-[length:var(--ctrl-fs-s)] phone:h-11 phone:px-3";

export function WatchPanel({ id }: { id: WindowId }) {
  const board = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const lists = useWatchlists();
  const grid = useWatchGrid(id);
  const preferred = usePeeked("watchColumns", useUiStore((s) => s.prefs.watchColumns));
  const chosen = useMemo(() => watchExtraColumns(preferred), [preferred]);
  const spec = densitySpec(useDensity());
  const cap = useWatchlistSymbolCap();
  const fit = useWatchFit(probe, chosen, spec);
  const wordless = fit.width > 0 && fit.width < BUTTON_WORDS_WIDTH;
  const metrics = watchBoardMetrics(spec, fit.scrollbarPx, chosen.length > 0);
  const pickers = useRef(new Map<number, WatchListPickerHandle>());
  const registerPicker = useCallback((cell: number, handle: WatchListPickerHandle | null) => {
    if (handle === null) pickers.current.delete(cell);
    else pickers.current.set(cell, handle);
  }, []);
  const requestCreate = useCallback((cell: number) => {
    pickers.current.get(cell)?.openCreate();
  }, []);

  const knownIds = useMemo(() => lists.map((list) => list.id), [lists]);
  const slots = useMemo(() => visibleCellSlots(grid, knownIds), [grid, knownIds]);
  const cellCount = grid.cols * grid.rows;
  const framed = cellCount > 1;
  const cellLists = useMemo(
    () => slots.map((slotId) => (slotId === null ? null : (listById(lists, slotId) ?? null))),
    [slots, lists],
  );
  const shownSymbolCount = useMemo(
    () => new Set(cellLists.flatMap((list) => list?.symbols ?? [])).size,
    [cellLists],
  );
  const totalSymbolCount = useMemo(() => allWatchlistSymbols(lists).size, [lists]);
  const addTarget = cellLists.find((list): list is Watchlist => list !== null) ?? lists[0];
  const renderPicker = (cell: number, inWindowHead = false) => (
    <WatchListPicker
      register={registerPicker}
      windowId={id}
      cellIndex={cell}
      lists={lists}
      slots={slots}
      inWindowHead={inWindowHead}
    />
  );

  return (
    <aside aria-label="관심종목" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WatchHead
        windowId={id}
        picker={framed ? null : renderPicker(0, true)}
        shownSymbolCount={shownSymbolCount}
        totalSymbolCount={totalSymbolCount}
        wordless={wordless}
        onAdd={() => { if (addTarget) openWatchSearch(addTarget); }}
      >
        <WatchViewSwitch window={id} narrow={fit.width < VIEW_WORDS_WIDTH} />
        <WatchArrayControls window={id} knownIds={knownIds} grid={grid} metrics={metrics} board={board} />
        <WatchColumnPicker hidden={fit.hidden} wordless={wordless} />
      </WatchHead>
      {cap !== null && totalSymbolCount > cap && (
        <div role="status" data-testid="watchlist-over-cap" className="flex-none border-b border-line-subtle bg-[var(--warning-soft)] px-[var(--win-pad-x)] py-1 text-xs text-warning">
          {watchlistOverCapNotice(cap)}
        </div>
      )}
      <WatchBoard
        sender={id}
        lists={lists}
        slots={slots}
        cellLists={cellLists}
        shape={grid}
        fit={fit}
        metrics={metrics}
        boardRef={board}
        probeRef={probe}
        renderPicker={renderPicker}
        onRequestCreate={requestCreate}
      />
    </aside>
  );
}

interface WatchHeadProps {
  readonly windowId: WindowId;
  readonly picker: ReactNode;
  readonly shownSymbolCount: number;
  readonly totalSymbolCount: number;
  readonly wordless: boolean;
  readonly onAdd: () => void;
  readonly children: ReactNode;
}

function WatchHead({ windowId, picker, shownSymbolCount, totalSymbolCount, wordless, onAdd, children }: WatchHeadProps) {
  const titledByHead = useWindowHeadSlot(windowId, "inline") !== null;
  const offline = useBeforeConnect() !== null;
  const cap = useWatchlistSymbolCap();
  const lead = (
    <>
      {picker}
      {cap === null ? (
        <span className="flex-none text-[length:var(--ctrl-fs-s)] text-text-3">{shownSymbolCount}종목</span>
      ) : (
        <span data-testid="watchlist-cap" className={`flex-none text-[length:var(--ctrl-fs-s)] ${totalSymbolCount >= cap ? "text-warning" : "text-text-3"}`}>
          {totalSymbolCount} / {cap}종목
        </span>
      )}
      {offline && <span className="min-w-0 shrink-[8] truncate pl-2 text-[length:var(--ctrl-fs-sub)] text-text-3">저장된 목록 · 시세 없음</span>}
    </>
  );
  const controls = (
    <>
      {children}
      <button type="button" className={ADD_BUTTON} title="관심종목에 넣기 (종목 검색)" aria-label="관심종목에 넣기" aria-haspopup="dialog" onClick={onAdd}>
        <span className="text-text"><PlusIcon size={14} /></span>
        {!wordless && "종목"}
      </button>
    </>
  );
  if (titledByHead) {
    return (
      <>
        <h2 className="sr-only">관심종목</h2>
        <WindowHeadOr windowId={windowId} slot="title">{lead}</WindowHeadOr>
        <WindowHeadOr windowId={windowId} slot="inline">{controls}</WindowHeadOr>
      </>
    );
  }
  return (
    <div className="flex h-[var(--win-head-h)] flex-none items-center gap-[var(--ctrl-gap-s)] pl-[var(--win-pad-x)] pr-[var(--win-gap)] phone:h-[52px]">
      <h2 className="sr-only">관심종목</h2>
      {lead}
      <span className="flex-1" />
      {controls}
    </div>
  );
}
