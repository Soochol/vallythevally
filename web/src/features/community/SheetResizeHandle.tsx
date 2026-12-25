import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { clampSheetDragWidth, SHEET_MIN_DRAG_WIDTH } from "./sheetLayout";

export interface SheetResizeHandleProps {
  readonly width: number;
  readonly shownWidth: number;
  readonly maxWidth: number;
  readonly availableWidth: number;
  onDrag(width: number | null): void;
  onRelease(width: number): void;
  onStep(direction: "wider" | "narrower"): void;
  onReset(): void;
}

export function SheetResizeHandle({ width, shownWidth, maxWidth, availableWidth, onDrag, onRelease, onStep, onReset }: SheetResizeHandleProps) {
  const dragging = useRef<{ startX: number; startWidth: number; latestWidth: number } | null>(null);

  const down = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { startX: event.clientX, startWidth: width, latestWidth: width };
    onDrag(width);
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    const next = clampSheetDragWidth(dragging.current.startWidth + dragging.current.startX - event.clientX, availableWidth);
    dragging.current.latestWidth = next;
    onDrag(next);
  };

  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    const finalWidth = dragging.current.latestWidth;
    dragging.current = null;
    onDrag(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onRelease(finalWidth);
  };

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    onStep(event.key === "ArrowLeft" ? "wider" : "narrower");
  };

  return (
    <div
      className="comm-panel-resize"
      data-testid="comm-panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="판 폭 조절"
      aria-valuenow={shownWidth}
      aria-valuemin={SHEET_MIN_DRAG_WIDTH}
      aria-valuemax={maxWidth}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={onReset}
      onKeyDown={key}
    />
  );
}
