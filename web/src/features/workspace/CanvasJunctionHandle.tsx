import { type PointerEvent as ReactPointerEvent, useEffect, useEffectEvent, useRef } from "react";
import { grabJunction, type CanvasJunction, type JunctionGrab } from "../../layout/canvas/junction";
import type { Offset } from "../../layout/canvas/snap";

export type JunctionHover = { key: string; grab: JunctionGrab; alone: boolean };

export function CanvasJunctionHandle({ junction, shift, layer, hovered, dragging, onHover, onPress, onLostCapture }: {
  junction: CanvasJunction;
  shift: Offset;
  layer: number;
  hovered: boolean;
  dragging: boolean;
  onHover(hover: JunctionHover | null): void;
  onPress(event: ReactPointerEvent<HTMLDivElement>, grab: JunctionGrab): void;
  onLostCapture(): void;
}) {
  const over = useRef<JunctionGrab | null>(null);
  const { key, center, size } = junction;
  const grabUnder = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return grabJunction(junction, { x: center.x + event.clientX - box.left - box.width / 2, y: center.y + event.clientY - box.top - box.height / 2 });
  };
  const hover = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" || event.buttons !== 0) return;
    over.current = grabUnder(event);
    onHover({ key, grab: over.current, alone: event.altKey });
  };
  const onAlt = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Alt" && over.current) onHover({ key, grab: over.current, alone: event.type === "keydown" });
  });
  useEffect(() => {
    if (!hovered) return;
    const listen = (event: KeyboardEvent) => onAlt(event);
    document.addEventListener("keydown", listen);
    document.addEventListener("keyup", listen);
    return () => {
      document.removeEventListener("keydown", listen);
      document.removeEventListener("keyup", listen);
    };
  }, [hovered]);
  return (
    <div
      data-chart-control=""
      data-canvas-junction={key}
      data-lit={hovered || dragging ? "" : undefined}
      className="canvas-junction"
      aria-hidden="true"
      style={{ left: center.x + shift.x - size.w / 2, top: center.y + shift.y - size.h / 2, width: size.w, height: size.h, zIndex: layer }}
      onPointerEnter={hover}
      onPointerMove={hover}
      onPointerLeave={() => { over.current = null; onHover(null); }}
      onPointerDown={(event) => onPress(event, grabUnder(event))}
      onLostPointerCapture={onLostCapture}
    />
  );
}
