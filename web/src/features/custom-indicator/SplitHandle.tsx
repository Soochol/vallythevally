import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { keepCodePanelLayout } from "../../persist/codePanelLayout";

const KEY_STEP = 24;

export interface SplitRange {
  readonly size: number;
  readonly min: number;
  readonly max: number;
}

export interface SplitHandleProps {
  readonly label: string;
  readonly value: number;
  readonly grows: "right" | "left";
  measure(): SplitRange | null;
  onSize(size: number): void;
  onReset(): void;
}

const within = ({ min, max }: SplitRange, size: number) => Math.max(min, Math.min(max, size));

export function SplitHandle({ label, value, grows, measure, onSize, onReset }: SplitHandleProps) {
  const drag = useRef<{ readonly x: number; readonly range: SplitRange } | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = grows === "right" ? 1 : -1;

  const start = (event: PointerEvent<HTMLDivElement>) => {
    const range = event.button === 0 ? measure() : null;
    if (!range) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, range };
    setDragging(true);
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const { x, range } = drag.current;
    onSize(within(range, range.size + (event.clientX - x) * direction));
  };

  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    keepCodePanelLayout();
  };

  const press = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const range = measure();
    if (!range) return;
    event.preventDefault();
    event.stopPropagation();
    onSize(within(range, range.size + (event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP) * direction));
    keepCodePanelLayout();
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      className="dock-divider code-divider"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      data-dragging={dragging ? "" : undefined}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={press}
      onDoubleClick={() => {
        onReset();
        keepCodePanelLayout();
      }}
    />
  );
}
