import { type CSSProperties, type RefObject, useEffect, useRef } from "react";
import { type EdgeReach, edgeLightStrength, leaningEdgePosition, leaningEdgeRadius, type NearbyEdgeLight, pinnedEdgePosition, smoothedTravel } from "./edgeLightGeometry";
import "./edge-light.css";

export function EdgeGlow() {
  return (
    <div className="edge-light" data-around="" aria-hidden="true">
      <div className="edge-light-halo" />
    </div>
  );
}

export function EdgeLight({ host, reach = "edges", activeHandle = null, moving = false, nearby = null }: {
  host: RefObject<HTMLElement | null>;
  reach?: EdgeReach;
  activeHandle?: string | null;
  moving?: boolean;
  nearby?: NearbyEdgeLight | null;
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
  useEffect(() => {
    const target = host.current;
    const element = light.current;
    if (!moving || !target || !element) return;
    const { width, height } = target.getBoundingClientRect();
    element.style.setProperty("--edge-spread", `circle ${leaningEdgeRadius({ width, height })}px`);
    let last: { x: number; y: number } | null = null;
    let travel = { x: 0, y: -1 };
    const lean = (event: PointerEvent) => {
      const at = { x: event.clientX, y: event.clientY };
      if (last) travel = smoothedTravel(travel, { x: at.x - last.x, y: at.y - last.y });
      last = at;
      const toward = leaningEdgePosition(travel);
      element.style.setProperty("--edge-x", toward.x);
      element.style.setProperty("--edge-y", toward.y);
    };
    window.addEventListener("pointermove", lean, true);
    return () => {
      window.removeEventListener("pointermove", lean, true);
      element.style.removeProperty("--edge-spread");
    };
  }, [host, moving]);
  const pinned = nearby ? { x: `${nearby.x}px`, y: `${nearby.y}px` } : pinnedEdgePosition(activeHandle);
  return (
    <div ref={light} className="edge-light" data-resizing={activeHandle === null ? undefined : ""} data-moving={moving ? "" : undefined} data-nearby={nearby ? "" : undefined} aria-hidden="true" style={{ "--edge-pin-x": pinned.x, "--edge-pin-y": pinned.y, "--edge-nearness": nearby?.strength } as CSSProperties}>
      <div className="edge-light-halo" />
    </div>
  );
}
