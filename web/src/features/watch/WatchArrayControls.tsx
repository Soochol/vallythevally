import { type RefObject, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { hiddenGroupCount, MAX_WATCH_COLS, MAX_WATCH_ROWS, placeWatchGroups, resizeWatchGrid, watchCellCount, type WatchGrid } from "../../layout/windows/watchGrid";
import { TapeMatrixIcon } from "../../ui/icons";
import { ArrayPicker } from "../array-picker/ArrayPicker";
import { arrayNote, type ArrayShape } from "../array-picker/arrayShape";
import { type WatchBoardMetrics, watchBoardScrollAxes } from "./watchBoardLayout";
import { resizeWatchCells } from "./watchGridActions";

const HEAD_BUTTON = "btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 rounded-m text-[length:var(--ctrl-fs-s)] phone:h-11 phone:min-w-11 phone:px-2";

interface WatchArrayControlsProps {
  readonly window: WindowId;
  readonly list: Watchlist;
  readonly grid: WatchGrid;
  readonly metrics: WatchBoardMetrics;
  readonly board: RefObject<HTMLElement | null>;
}

export function WatchArrayControls({ window, list, grid, metrics, board }: WatchArrayControlsProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cellCount = watchCellCount(grid);
  const groupIds = list.groups.map((group) => group.id);
  const noteFor = (preview: ArrayShape) => {
    const next = resizeWatchGrid(grid, groupIds, preview.cols, preview.rows);
    const covered = hiddenGroupCount(placeWatchGroups(next, groupIds), watchCellCount(next));
    const body = { width: board.current?.offsetWidth ?? 0, height: board.current?.offsetHeight ?? 0 };
    return arrayNote(covered > 0 ? `${covered}묶음` : null, watchBoardScrollAxes(body, preview, metrics));
  };
  return (
    <>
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
