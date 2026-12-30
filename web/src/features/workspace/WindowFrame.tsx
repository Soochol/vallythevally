import { type CSSProperties, type HTMLAttributes, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { EdgeZone } from "../../layout/canvas/grabZone";
import type { ResizeHandle } from "../../layout/canvas/snap";
import type { WindowId } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { useLayoutStore } from "../../stores/layout";
import { applySymbolDrop, canDropDraggedSymbol, isSymbolDropKind, readDraggedSymbol, useSymbolDragStore } from "../../stores/symbolDrag";
import { EdgeLight } from "../ui/EdgeLight";
import type { NearbyEdgeLight } from "../ui/edgeLightGeometry";
import { useIsActiveFrame } from "./activeFrame";
import { SymbolDropOverlay } from "./SymbolDragOverlay";

export type FrameBindings = {
  activate(event: globalThis.PointerEvent): void;
  header: Pick<HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onDoubleClick" | "onKeyDown" | "onLostPointerCapture" | "onFocus">;
  resize(handle: ResizeHandle): HTMLAttributes<HTMLDivElement>["onPointerDown"];
  hoverResize?(handle: ResizeHandle): HTMLAttributes<HTMLDivElement>["onPointerMove"];
  leaveResize?(): void;
};

export type ResizePart = "raised" | "together" | "aside";

const HANDLES: readonly ResizeHandle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

export function WindowFrame({ id, name, rect, insetBottom = 0, headInsetRight = 0, layer, panelId, overflow, header, bindings, maximized, active, front = false, alwaysOnTop = false, edged = false, surface = "canvas", activeResizeHandle = null, edgeZone = null, floatId, leaving = false, dragging = false, resizePart = null, resizable = true, carried, nearby = null }: {
  surface?: "canvas" | "dock-float";
  id: WindowId;
  name: string;
  rect: Rect;
  insetBottom?: number;
  headInsetRight?: number;
  layer: number;
  panelId: string;
  overflow: "auto" | "hidden";
  header: ReactNode;
  bindings: FrameBindings;
  maximized: boolean;
  active: boolean;
  front?: boolean;
  alwaysOnTop?: boolean;
  edged?: boolean;
  activeResizeHandle?: ResizeHandle | null;
  edgeZone?: { handle: ResizeHandle; zone: EdgeZone } | null;
  floatId?: string;
  leaving?: boolean;
  dragging?: boolean;
  resizePart?: ResizePart | null;
  resizable?: boolean;
  carried?: { w: number; h: number; inset: number };
  nearby?: NearbyEdgeLight | null;
}) {
  const frame = useRef<HTMLElement>(null);
  const activeWindow = useIsActiveFrame(id);
  const activate = useEffectEvent((event: globalThis.PointerEvent) => bindings.activate(event));
  const kind = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.kind ?? null);
  const dragPayload = useSymbolDragStore((s) => s.payload);
  const dragTarget = useSymbolDragStore((s) => s.target);
  const canDrop = kind !== null && isSymbolDropKind(kind);
  const dropActive = canDrop && dragPayload !== null && dragPayload.sourceWindow !== id && dragTarget?.surface === "panel" && dragTarget.windowId === id;
  useLayoutEffect(() => {
    const element = frame.current!;
    element.addEventListener("pointerdown", activate, true);
    return () => element.removeEventListener("pointerdown", activate, true);
  }, []);
  useEffect(() => {
    const el = frame.current;
    if (!el || !canDrop || !kind) return;
    const acceptDrag = (event: DragEvent) => {
      if (!canDropDraggedSymbol(event.dataTransfer, id)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      useSymbolDragStore.getState().setTarget({ windowId: id, kind, surface: "panel" });
    };
    const onDragLeave = (event: DragEvent) => {
      if (!el.contains(event.relatedTarget as Node | null)) {
        const current = useSymbolDragStore.getState().target;
        if (current?.windowId === id && current.surface === "panel") useSymbolDragStore.getState().setTarget(null);
      }
    };
    const onDrop = (event: DragEvent) => {
      const payload = readDraggedSymbol(event.dataTransfer);
      if (!payload || payload.sourceWindow === id) return;
      event.preventDefault();
      applySymbolDrop(id, kind, payload, "panel");
    };
    el.addEventListener("dragenter", acceptDrag);
    el.addEventListener("dragover", acceptDrag);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    return () => {
      el.removeEventListener("dragenter", acceptDrag);
      el.removeEventListener("dragover", acceptDrag);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
    };
  }, [id, kind, canDrop]);
  return (
    <section ref={frame} data-canvas-window={surface === "canvas" ? id : undefined} data-dock-float={surface === "dock-float" ? id : undefined} data-dock-float-id={floatId} data-leaving={leaving ? "" : undefined} data-dragging={dragging ? "" : undefined} data-resize-part={resizePart ?? undefined} data-carried={carried ? "" : undefined} data-kind={kind ?? undefined} data-active-cell={active ? "" : undefined} data-front={front ? "" : undefined} data-active-window={activeWindow ? "" : undefined} data-edged={edged ? "" : undefined} data-always-on-top={alwaysOnTop ? "" : undefined} data-maximized={maximized ? "" : undefined} data-chart-escape-owner={maximized ? "" : undefined} data-symbol-drop-active={dropActive ? "" : undefined} aria-label={`${name} 창`} className="window-frame" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: layer, ...(carried && { "--carried-w": `${carried.w}px`, "--carried-h": `${carried.h}px`, "--carried-x": `${carried.inset}px` }) } as CSSProperties}>
      <div className="window-surface">
        <div tabIndex={0} role="group" aria-label={`${name} 창 머리`} data-window-header={id} data-chart-control="" className="window-head" style={headInsetRight > 0 ? { marginRight: headInsetRight } : undefined} {...bindings.header}>{header}</div>
        <div id={panelId} className={`window-panel overflow-${overflow}`} style={insetBottom > 0 ? { paddingBottom: insetBottom } : undefined} />
        {dropActive && dragPayload && kind && <SymbolDropOverlay kind={kind} payload={dragPayload} />}
      </div>
      {resizable && !maximized && <EdgeLight host={frame} reach={surface === "canvas" ? "none" : "edges"} activeHandle={activeResizeHandle} moving={dragging} nearby={nearby} />}
      {resizable && !maximized && HANDLES.map((handle) => <div key={handle} data-chart-control="" data-resize-handle={handle} data-active-handle={activeResizeHandle === handle ? "" : undefined} data-edge-zone={edgeZone?.handle === handle ? edgeZone.zone : undefined} aria-label={`${name} 창 크기 ${handle}`} className={`window-resize window-resize-${handle}`} onPointerDown={bindings.resize(handle)} onPointerMove={bindings.hoverResize?.(handle)} onPointerLeave={bindings.leaveResize} onLostPointerCapture={bindings.header.onLostPointerCapture} />)}
    </section>
  );
}
