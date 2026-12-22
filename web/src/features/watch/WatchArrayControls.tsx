import { type RefObject, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { hiddenSlotCount, MAX_WATCH_COLS, MAX_WATCH_ROWS, watchCellCount, type WatchGrid } from "../../layout/windows/watchGrid";
import { TapeMatrixIcon } from "../../ui/icons";
import { ArrayPicker } from "../array-picker/ArrayPicker";
import { arrayNote, type ArrayShape } from "../array-picker/arrayShape";
import { type WatchBoardMetrics, watchBoardScrollAxes } from "./watchBoardLayout";
import { resizeWatchSlots } from "./watchGridActions";

const HEAD_BUTTON = "btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 rounded-m text-[length:var(--ctrl-fs-s)] phone:h-11 phone:min-w-11 phone:px-2";

interface WatchArrayControlsProps {
  readonly window: WindowId;
  readonly knownIds: readonly string[];
  readonly grid: WatchGrid;
  readonly metrics: WatchBoardMetrics;
  readonly board: RefObject<HTMLElement | null>;
}

export function WatchArrayControls({ window, knownIds, grid, metrics, board }: WatchArrayControlsProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cellCount = watchCellCount(grid);
  const noteFor = (preview: ArrayShape) => {
    const covered = hiddenSlotCount(grid, preview.cols, preview.rows, knownIds);
    const body = {
      width: Math.max(0, (board.current?.offsetWidth ?? 0) - metrics.boardInsetX),
      height: board.current?.offsetHeight ?? 0,
    };
    return arrayNote(covered > 0 ? `${covered}목록` : null, watchBoardScrollAxes(body, preview, metrics), "widen");
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`${HEAD_BUTTON} ${open ? "bg-accent-soft text-text" : ""}`}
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
            resizeWatchSlots(window, cols, rows, knownIds);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
