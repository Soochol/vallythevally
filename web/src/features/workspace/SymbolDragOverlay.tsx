import { type DragEvent as ReactDragEvent, useEffect, useState } from "react";
import type { WindowKind } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import type { SetSide } from "../../layout/symbolSet";
import { windowIdFromTarget } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { canStartSymbolSet, symbolDropBadgeText, useSymbolDragStore, type SymbolDragPayload } from "../../stores/symbolDrag";
import { setSurfaceOf } from "../../stores/symbolSetPlan";
import { useUiStore } from "../../stores/ui";
import { addSymbolSet, symbolSetReason } from "./manage";
import { arrivalRect, setDropZones } from "./symbolSetZones";

const CHIP_OFFSET = 14;

const SET_ZONE_LABELS: Readonly<Record<SetSide, string>> = { left: "옆에 한 벌 더", bottom: "아래에 한 벌 더" };
const SET_SIDES: readonly SetSide[] = ["left", "bottom"];

const boxStyle = ({ x, y, w, h }: Rect) => ({ left: x, top: y, width: w, height: h });

function SymbolSetDropZones({ payload, source }: { payload: SymbolDragPayload; source: NonNullable<SymbolDragPayload["sourceWindow"]> }) {
  const [hovered, setHovered] = useState<SetSide | null>(null);
  const windows = useLayoutStore((s) => s.layout.windows);
  const placement = useLayoutStore((s) => s.layout.placement);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const workspaceArea = useLayoutStore((s) => s.workspaceArea);
  const mode = useUiStore((s) => s.prefs.placementMode);
  const surface = setSurfaceOf(mode === "canvas", canvasArea, workspaceArea);
  const zones = surface && setDropZones(windows, placement, surface);
  if (!surface || !zones) return null;
  const target = { code: payload.code, name: payload.name };
  const plan = hovered && useLayoutStore.getState().planSymbolSet({ side: hovered, target, source, activeCell: useSelectionStore.getState().activeCell });
  const arrival = plan?.kind === "planned" ? arrivalRect(plan.windows, plan.placement, surface, plan.added) : null;
  const refusal = hovered && plan?.kind === "refused" ? { zone: zones[hovered], reason: symbolSetReason(plan.reason) } : null;
  const zoneHandlers = (side: SetSide) => {
    const accept = (event: ReactDragEvent) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      useSymbolDragStore.getState().setTarget(null);
      setHovered(side);
    };
    return {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (event: ReactDragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(null);
      },
      onDrop: (event: ReactDragEvent) => {
        event.preventDefault();
        addSymbolSet({ side, target, source });
        useSymbolDragStore.getState().end();
      },
    };
  };
  return (
    <>
      {arrival && (
        <div className="symbol-set-preview" data-symbol-set-preview="" aria-hidden="true" style={boxStyle(arrival)}>
          <div className="symbol-drop-badge symbol-set-preview-badge">
            <span>{payload.name} 한 벌 더 놓기</span>
            <span className="symbol-set-preview-note">지금 창은 나머지 자리로 모입니다</span>
          </div>
        </div>
      )}
      {refusal && (
        <div className="symbol-drop-badge symbol-set-refusal" data-symbol-set-refusal="" aria-hidden="true" style={{ left: refusal.zone.x, top: refusal.zone.y }}>
          {refusal.reason}
        </div>
      )}
      {SET_SIDES.map((side) => (
        <div key={side} className="symbol-set-zone" data-symbol-set-zone={side} data-hovered={hovered === side ? "" : undefined} data-previewing={arrival ? "" : undefined} style={boxStyle(zones[side])} {...zoneHandlers(side)}>
          {SET_ZONE_LABELS[side]}
        </div>
      ))}
    </>
  );
}

export function SymbolDragOverlay() {
  const payload = useSymbolDragStore((s) => s.payload);
  const outsideSource = useSymbolDragStore((s) => s.outsideSource);
  const point = useSymbolDragStore((s) => s.point);
  const verb = useSymbolDragStore((s) => s.verb);
  const offersSet = useLayoutStore((s) => payload !== null && canStartSymbolSet(payload, s.layout.windows));

  useEffect(() => {
    if (payload === null) return;
    const onDragOver = (event: DragEvent) => {
      const source = payload.sourceWindow;
      const insideSource = payload.cell === undefined && source !== null && windowIdFromTarget(event.target) === source;
      useSymbolDragStore.getState().move({ x: event.clientX, y: event.clientY }, !insideSource);
    };
    const onFinish = () => useSymbolDragStore.getState().end();
    window.addEventListener("dragover", onDragOver, true);
    window.addEventListener("dragend", onFinish, true);
    window.addEventListener("drop", onFinish, false);
    return () => {
      window.removeEventListener("dragover", onDragOver, true);
      window.removeEventListener("dragend", onFinish, true);
      window.removeEventListener("drop", onFinish, false);
    };
  }, [payload]);

  if (!payload || !point || (!outsideSource && verb === null)) return null;
  return (
    <>
      {offersSet && outsideSource && payload.sourceWindow !== null && <SymbolSetDropZones payload={payload} source={payload.sourceWindow} />}
      <div
        data-symbol-drag-chip=""
        className="symbol-drag-chip"
        aria-hidden="true"
        style={{ transform: `translate(${point.x + CHIP_OFFSET}px, ${point.y + CHIP_OFFSET}px)` }}
      >
        <span className="symbol-drag-chip-name">{payload.name}</span>
        {outsideSource ? <span className="symbol-drag-chip-code">{payload.code}</span> : <span data-symbol-drag-verb="">{verb}</span>}
      </div>
    </>
  );
}

export function SymbolDropOverlay({ kind, payload }: { kind: WindowKind; payload: SymbolDragPayload }) {
  return (
    <div className="symbol-drop-overlay" aria-hidden="true">
      <div className="symbol-drop-badge" data-symbol-drop-badge="">
        {symbolDropBadgeText(kind, payload)}
      </div>
    </div>
  );
}
