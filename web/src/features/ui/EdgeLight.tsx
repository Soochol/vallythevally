import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { type EdgeReach, edgeLightStrength, pinnedEdgePosition } from "./edgeLightGeometry";
import "./edge-light.css";

export function EdgeLight({ host, reach = "edges", activeHandle = null }: {
  host: RefObject<HTMLElement | null>;
  reach?: EdgeReach;
  activeHandle?: string | null;
}) {
  const light = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = host.current;
    const element = light.current;
    if (!target || !element) return;
    let scheduled = 0;
    let latest: PointerEvent | null = null;
    const paint = () => {
      scheduled = 0;
      if (!latest) return;
      const box = target.getBoundingClientRect();
      const point = { x: latest.clientX - box.left, y: latest.clientY - box.top };
      const strength = latest.buttons === 0 ? edgeLightStrength(point, box, reach) : 0;
      element.style.setProperty("--edge-strength", String(strength));
      if (strength === 0) return;
      element.style.setProperty("--edge-x", `${(point.x / box.width) * 100}%`);
      element.style.setProperty("--edge-y", `${(point.y / box.height) * 100}%`);
    };
    const follow = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      latest = event;
      if (scheduled === 0) scheduled = requestAnimationFrame(paint);
    };
    const fade = () => {
      latest = null;
      element.style.removeProperty("--edge-strength");
    };
    target.addEventListener("pointermove", follow);
    target.addEventListener("pointerleave", fade);
    return () => {
      cancelAnimationFrame(scheduled);
      target.removeEventListener("pointermove", follow);
      target.removeEventListener("pointerleave", fade);
    };
  }, [host, reach]);
  const pinned = pinnedEdgePosition(activeHandle);
  return (
    <div ref={light} className="edge-light" data-resizing={activeHandle === null ? undefined : ""} aria-hidden="true" style={{ "--edge-pin-x": pinned.x, "--edge-pin-y": pinned.y } as CSSProperties}>
      <div className="edge-light-halo" />
    </div>
  );
}
