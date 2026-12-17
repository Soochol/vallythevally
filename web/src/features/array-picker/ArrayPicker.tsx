import { type CSSProperties, type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import type { ArrayShape } from "./arrayShape";

interface Props {
  readonly shape: ArrayShape;
  readonly maxCols: number;
  readonly maxRows: number;
  readonly note: (preview: ArrayShape) => string;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly testId: string;
  readonly onPick: (cols: number, rows: number) => void;
  readonly onClose: () => void;
}

const upTo = (max: number): number[] => Array.from({ length: max }, (_, at) => at + 1);

export function ArrayPicker({ shape, maxCols, maxRows, note, anchor, testId, onPick, onClose }: Props) {
  const [preview, setPreview] = useState<ArrayShape>({ cols: shape.cols, rows: shape.rows });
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
    focusCell(Math.min(maxCols, Math.max(1, cols + move[0])), Math.min(maxRows, Math.max(1, rows + move[1])));
  };


  return (
    <Popover
      solid
      anchor={anchor}
      releasesClick={(target) => anchor.current?.contains(target) === true}
      onClose={onClose}
      role="dialog"
      aria-label="배열 고르기"
      style={{ "--array-cols": maxCols } as CSSProperties}
      className="array-pop"
      data-testid={`${testId}-popover`}
    >
      <PopoverFrame
        head={{
          title: "배열",
          aside: (
            <span aria-live="polite" data-testid={`${testId}-caption`}>
              {preview.cols} × {preview.rows} · {preview.cols * preview.rows}칸
            </span>
          ),
        }}
      >
        <div
          ref={matrix}
          className="array-matrix"
          role="group"
          aria-label="열과 행 고르기"
          onKeyDown={onKeyDown}
          onPointerLeave={() => setPreview({ cols: shape.cols, rows: shape.rows })}
        >
          {upTo(maxRows).map((rows) =>
            upTo(maxCols).map((cols) => {
              const current = cols === shape.cols && rows === shape.rows;
              return (
                <button
                  key={`${cols}x${rows}`}
                  type="button"
                  className="array-btn"
                  data-c={cols}
                  data-r={rows}
                  data-on={cols <= preview.cols && rows <= preview.rows ? "" : undefined}
                  data-testid={`${testId}-${cols}x${rows}`}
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
        <p className="array-note" data-testid={`${testId}-note`}>{note(preview)}</p>
      </PopoverFrame>
    </Popover>
  );
}
