import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { hiddenSymbolCount, MAX_TAPE_COLS, MAX_TAPE_ROWS, type TapeGrid } from "../../layout/windows/tapeMatrixConfig";
import { type TapeBodySize, type TapeGridMetrics, tapeLayoutNote, tapeScrollAxes } from "./tapeGridLayout";

interface Props {
  readonly grid: TapeGrid;
  readonly body: TapeBodySize;
  readonly metrics: TapeGridMetrics;
  readonly showTotals: boolean;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly onPick: (cols: number, rows: number) => void;
  readonly onClose: () => void;
}

const COLS = Array.from({ length: MAX_TAPE_COLS }, (_, at) => at + 1);
const ROWS = Array.from({ length: MAX_TAPE_ROWS }, (_, at) => at + 1);

export function TapeArrayPicker({ grid, body, metrics, showTotals, anchor, onPick, onClose }: Props) {
  const [preview, setPreview] = useState({ cols: grid.cols, rows: grid.rows });
  const matrix = useRef<HTMLDivElement>(null);

  const focusCell = (cols: number, rows: number) => {
    matrix.current?.querySelector<HTMLElement>(`[data-c="${cols}"][data-r="${rows}"]`)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const cols = Number(target.dataset.c);
    const rows = Number(target.dataset.r);
    if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
    const step: Record<string, readonly [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    const move = step[event.key];
    if (!move) return;
    event.preventDefault();
    focusCell(Math.min(MAX_TAPE_COLS, Math.max(1, cols + move[0])), Math.min(MAX_TAPE_ROWS, Math.max(1, rows + move[1])));
  };

  const hidden = hiddenSymbolCount({ ...grid, cols: preview.cols, rows: preview.rows });
  const note = tapeLayoutNote(hidden, tapeScrollAxes(body, preview, showTotals, metrics));

  return (
    <Popover
      solid
      anchor={anchor}
      releasesClick={(target) => anchor.current?.contains(target) === true}
      onClose={onClose}
      role="dialog"
      aria-label="배열 고르기"
      className="tm-pop tm-pop-array"
      data-testid="tape-array-popover"
    >
      <PopoverFrame
        head={{
          title: "배열",
          aside: (
            <span aria-live="polite" data-testid="tape-array-caption">
              {preview.cols} × {preview.rows} · {preview.cols * preview.rows}칸
            </span>
          ),
        }}
      >
        <div
          ref={matrix}
          className="tm-array-matrix"
          role="group"
          aria-label="열과 행 고르기"
          onKeyDown={onKeyDown}
          onPointerLeave={() => setPreview({ cols: grid.cols, rows: grid.rows })}
        >
          {ROWS.map((rows) =>
            COLS.map((cols) => {
              const current = cols === grid.cols && rows === grid.rows;
              return (
                <button
                  key={`${cols}x${rows}`}
                  type="button"
                  className="tm-array-btn"
                  data-c={cols}
                  data-r={rows}
                  data-on={cols <= preview.cols && rows <= preview.rows ? "" : undefined}
                  data-testid={`tape-array-${cols}x${rows}`}
                  aria-label={`${cols}열 ${rows}행`}
                  aria-pressed={current}
                  ref={(element) => {
                    if (current) element?.setAttribute("autofocus", "");
                  }}
                  onPointerEnter={() => setPreview({ cols, rows })}
                  onFocus={() => setPreview({ cols, rows })}
                  onClick={() => onPick(cols, rows)}
                />
              );
            }),
          )}
        </div>
        <p className="tm-array-note" data-testid="tape-array-note">{note}</p>
      </PopoverFrame>
    </Popover>
  );
}
