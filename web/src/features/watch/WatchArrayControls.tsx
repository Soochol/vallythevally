import { type RefObject, useCallback, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { hiddenGroupCount, MAX_WATCH_COLS, MAX_WATCH_ROWS, unseenGroups, watchCellCount, type WatchGrid, type WatchPlacement } from "../../layout/windows/watchGrid";
import { TapeMatrixIcon } from "../../ui/icons";
import { ArrayPicker } from "../array-picker/ArrayPicker";
import { arrayNote, type ArrayShape } from "../array-picker/arrayShape";
import { Menu, type MenuItem } from "../menu/Menu";
import { type WatchBoardMetrics, watchBoardScrollAxes } from "./watchBoardLayout";
import { resizeWatchCells, showAllWatchGroups, showWatchGroup } from "./watchGridActions";

const HEAD_BUTTON = "btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 rounded-m text-[length:var(--ctrl-fs-s)] phone:h-11 phone:min-w-11 phone:px-2";

interface WatchArrayControlsProps {
  readonly window: WindowId;
  readonly list: Watchlist;
  readonly grid: WatchGrid;
  readonly placement: WatchPlacement;
  readonly metrics: WatchBoardMetrics;
  readonly board: RefObject<HTMLElement | null>;
}

export function WatchArrayControls({ window, list, grid, placement, metrics, board }: WatchArrayControlsProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cellCount = watchCellCount(grid);
  const hidden = hiddenGroupCount(placement, cellCount);
  const noteFor = (preview: ArrayShape) => {
    const next = cellCount === 1 && hidden === 0 ? 0 : hiddenGroupCount(placement, preview.cols * preview.rows);
    const body = { width: board.current?.offsetWidth ?? 0, height: board.current?.offsetHeight ?? 0 };
    return arrayNote(next > 0 ? `${next}그룹` : null, watchBoardScrollAxes(body, preview, metrics));
  };
  return (
    <>
      <HiddenGroups window={window} list={list} grid={grid} />
      <button
        ref={trigger}
        type="button"
        className={`${HEAD_BUTTON} ${open ? "bg-accent-soft text-accent" : ""}`}
        data-testid="watch-array-btn"
        title="배열"
        aria-label={`배열 ${grid.cols}열 ${grid.rows}행`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <TapeMatrixIcon size={14} />
        {cellCount > 1 && <span>{grid.cols} × {grid.rows}</span>}
      </button>
      {open && (
        <ArrayPicker
          shape={grid}
          maxCols={MAX_WATCH_COLS}
          maxRows={MAX_WATCH_ROWS}
          note={noteFor}
          testId="watch-array"
          anchor={trigger}
          onPick={(cols, rows) => {
            setOpen(false);
            resizeWatchCells(window, list, cols, rows);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function HiddenGroups({ window, list, grid }: Pick<WatchArrayControlsProps, "window" | "list" | "grid">) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }, []);
  const unseen = unseenGroups(grid, list.groups.map((group) => group.id));
  if (unseen.length === 0) return null;
  const items: MenuItem[] = [
    { kind: "action", label: "모두 보이기", onSelect: () => showAllWatchGroups(window, list) },
    { kind: "separator" },
    ...list.groups.filter((group) => unseen.includes(group.id)).map((group): MenuItem => ({
      kind: "action",
      label: group.name,
      hint: `${group.symbols.length}`,
      onSelect: () => showWatchGroup(window, list, group.id),
    })),
  ];
  return (
    <div ref={root} className="relative flex-none">
      <button
        ref={trigger}
        type="button"
        className={HEAD_BUTTON}
        data-testid="watch-hidden-btn"
        title="이 창에서 가려진 그룹을 다시 보입니다"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        가려진 {unseen.length}그룹
      </button>
      {open && <Menu label="가려진 그룹" items={items} onClose={close} root={root} className="absolute right-0 top-[calc(100%+4px)] max-h-[70vh] overflow-auto" />}
    </div>
  );
}
