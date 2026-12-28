import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import type { DockLayout, DockSpace, GutterBox } from "../../layout/dock/geometry";
import type { Junction } from "../../layout/dock/junction";
import type { DockPlacement, Rect } from "../../layout/placement";
import { useSelectionStore } from "../../stores/selection";
import type { CommitRatios } from "./Divider";
import type { Point } from "./dockSideSize";
import { FlowingLight, type LightLine } from "./FlowingLight";
import { junctionStart, junctionStopNotice, moveJunction, type JunctionAxis, type JunctionMove, type JunctionStart } from "./junctionDrag";
import { watchPointerCapture } from "./pointerCapture";

const AXES: readonly JunctionAxis[] = ["row", "column"];

type Drag = { pointer: number; from: Point; at: Point; alt: boolean; start: JunctionStart; dock: DockPlacement; notified: Record<JunctionAxis, boolean>; result: JunctionMove | null };

const lineOf = (box: GutterBox, center: Point, full: boolean): LightLine =>
  box.node.dir === "row"
    ? { axis: "x", center: box.rect.x + box.rect.w / 2, start: box.bounds.y, length: box.bounds.h, at: center.y, full }
    : { axis: "y", center: box.rect.y + box.rect.h / 2, start: box.bounds.x, length: box.bounds.w, at: center.x, full };

const place = (rect: Rect) => ({ left: rect.x, top: rect.y, width: rect.w, height: rect.h });

export function DockJunction({ junction, layout, dock, space, onDraft, onCommit }: { junction: Junction; layout: DockLayout; dock: DockPlacement; space: DockSpace; onDraft(dock: DockPlacement | null): void; onCommit: CommitRatios }) {
  const element = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const live = useRef({ dock, junction, space, onDraft, onCommit });
  live.current = { dock, junction, space, onDraft, onCommit };
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [shown, setShown] = useState<JunctionMove | null>(null);
  const lines = layout.gutters.filter((box) => box.path.join() === junction.rowPath.join() || box.path.join() === junction.columnPath.join());

  const step = (current: Drag) => {
    const now = live.current;
    const delta = { x: current.at.x - current.from.x, y: current.at.y - current.from.y };
    const result = moveJunction(current.dock, now.junction, current.start, delta, current.alt, now.space);
    if (!result) return;
    for (const axis of AXES) {
      const shrinking = result.clamped[axis];
      if (shrinking && !current.notified[axis]) useSelectionStore.getState().showToast(junctionStopNotice(result.boxes[axis], now.space, shrinking));
      current.notified[axis] = shrinking !== null;
    }
    current.result = result;
    now.onDraft(result.dock);
    setShown(result);
  };
  const end = () => {
    drag.current = null;
    document.documentElement.classList.remove("dock-resizing-junction");
    setDragging(false);
    setShown(null);
  };
  const finish = (commit: boolean) => {
    const current = drag.current;
    if (!current) return;
    end();
    if (commit && current.result) live.current.onCommit(current.result.dock, current.dock);
    live.current.onDraft(null);
  };
  const cancel = () => {
    const current = drag.current;
    if (!current) return;
    end();
    live.current.onDraft(null);
    if (element.current?.hasPointerCapture(current.pointer)) element.current.releasePointerCapture(current.pointer);
  };

  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.type === "keydown") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      const current = drag.current;
      if (event.key !== "Alt" || !current) return;
      event.preventDefault();
      current.alt = event.type === "keydown";
      step(current);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onKey, true);
    };
  }, [dragging]);

  useEffect(() => () => {
    document.documentElement.classList.remove("dock-resizing-junction");
    if (!drag.current) return;
    drag.current = null;
    live.current.onDraft(null);
  }, []);

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    const now = live.current;
    const origin = junctionStart(now.dock, now.junction, now.space);
    if (!origin) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = { x: event.clientX, y: event.clientY };
    const current: Drag = { pointer: event.pointerId, from: at, at, alt: event.altKey, start: origin, dock: now.dock, notified: { row: false, column: false }, result: null };
    drag.current = current;
    document.documentElement.classList.add("dock-resizing-junction");
    setDragging(true);
    watchPointerCapture(event.currentTarget, event.pointerId, () => drag.current === current, () => finish(true));
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    current.alt = event.altKey;
    current.at = { x: event.clientX, y: event.clientY };
    step(current);
  };

  const center = { x: junction.rect.x + junction.rect.w / 2, y: junction.rect.y + junction.rect.h / 2 };
  return (
    <>
      <FlowingLight lines={hovered || dragging ? lines.map((box) => lineOf(box, center, Boolean(shown?.stops[box.node.dir]))) : []} dragging={dragging} />
      <div ref={element} data-chart-control data-dock-junction className="dock-junction" aria-hidden="true" data-dragging={dragging ? "" : undefined}
        style={place(junction.rect)}
        onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
        onPointerDown={start} onPointerMove={move} onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(true)} />
    </>
  );
}
