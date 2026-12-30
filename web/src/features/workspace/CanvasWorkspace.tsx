import { type Area, headInsetBeyondArea, listInsetBelowArea } from "../../layout/canvas/geometry";
import { isAlwaysOnTop, rectsForArea, windowLayers } from "../../layout/canvas/arrange";
import { enlargedRects, enlargeShare } from "../../layout/enlarge";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";
import { windowName, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { CanvasJunctionHandle } from "./CanvasJunctionHandle";
import { canvasPanelId, useCanvasInteraction } from "./canvasInteraction";
import { EdgeGlow } from "../ui/EdgeLight";
import { CornerBars } from "./CornerBars";
import { EdgeBars } from "./EdgeBars";
import { nearbyLight } from "./moveLight";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { type ResizePart, WindowFrame } from "./WindowFrame";
import { WindowHeader } from "./WindowHeader";
import { framesWithoutGap } from "./frameEdges";

export function CanvasWorkspace({ canvas, windows, roster, refs, area }: { canvas: CanvasPlacement; windows: readonly WindowState[]; roster: readonly WindowState[]; refs: readonly WindowRef[]; area: Area }) {
  const interaction = useCanvasInteraction(canvas, windows, refs, area);
  const active = useSelectionStore((s) => s.activeCell);
  const boxes = rectsForArea(interaction.shown, refs, area);
  const layers = windowLayers(interaction.shown);
  const placed: ReadonlyMap<WindowId, Rect> = new Map(windows.map((window) => [window.id, boxes[window.id]!]));
  const focus = windows.find((window) => window.id === interaction.maximized);
  const drawn = focus ? enlargedRects(placed, focus.id, area, enlargeShare(focus.kind)) : placed;
  const { preview, movingWindow } = interaction;
  const frontmost = interaction.shown.order.findLast((id) => placed.has(id));
  const carried = preview && movingWindow ? { id: movingWindow, rect: preview.carried } : null;
  const approaching = movingWindow && !preview ? drawn.get(movingWindow) : undefined;
  const edged = framesWithoutGap(new Map([...drawn].filter(([id]) => id !== carried?.id)), layers);
  const resizePart = (id: WindowId): ResizePart | null => {
    if (!interaction.changing) return null;
    if (!interaction.changing.has(id)) return "aside";
    return interaction.raised ? "raised" : "together";
  };
  return (
    <div className="canvas-workspace">
      <div className="canvas-stage" data-canvas-stage="" data-canvas-dragging={interaction.dragging ? "" : undefined}>
        {windows.map((window) => {
          const alwaysOnTop = isAlwaysOnTop(interaction.shown, window.id);
          const box = drawn.get(window.id)!;
          const chip = carried?.id === window.id ? carried.rect : null;
          const rect = chip ? { ...box, x: chip.x - chip.inset, y: chip.y } : box;
          return (
            <WindowFrame
              key={window.id}
              id={window.id}
              name={windowName(roster, window)}
              rect={rect}
              insetBottom={listInsetBelowArea(window.kind, box, area)}
              headInsetRight={chip ? 0 : headInsetBeyondArea(box, area)}
              layer={chip ? roster.length + 2 : layers.get(window.id) ?? 1}
              carried={chip ?? undefined}
              nearby={approaching && window.id !== movingWindow ? nearbyLight(approaching, box) : null}
              resizable={!focus && !chip}
              panelId={canvasPanelId(window.id)}
              overflow={WINDOW_KIND_VIEWS[window.kind].content.overflow}
              bindings={interaction.bindings(window)}
              maximized={interaction.maximized === window.id}
              front={frontmost === window.id}
              alwaysOnTop={alwaysOnTop}
              edged={edged.has(window.id)}
              dragging={interaction.movingWindow === window.id}
              resizePart={resizePart(window.id)}
              active={window.kind === "chart" && active === window.id}
              activeResizeHandle={interaction.lit.get(window.id) ?? null}
              edgeZone={interaction.edgeZone?.window === window.id ? interaction.edgeZone : null}
              header={
                <WindowHeader
                  window={window}
                  maximized={interaction.maximized === window.id}
                  onMaximize={() => interaction.toggleMaximize(window)}
                  alwaysOnTop={alwaysOnTop}
                  onToggleAlwaysOnTop={() => interaction.toggleAlwaysOnTop(window)}
                />
              }
            />
          );
        })}
        <EdgeBars grip={interaction.grip} held={interaction.changing !== null} raised={interaction.raised} joined={interaction.joined} layer={roster.length + 1} />
        <CornerBars bars={interaction.cornerBars} held={interaction.changing !== null} raised={interaction.raised} layer={roster.length + 1} />
        {interaction.junctions.map((junction) => (
          <CanvasJunctionHandle
            key={junction.key}
            junction={junction}
            shift={interaction.grabbedJunction === junction.key ? interaction.junctionShift : { x: 0, y: 0 }}
            layer={roster.length + 1}
            hovered={interaction.hoveredJunction === junction.key}
            onHover={interaction.hoverJunction}
            onPress={interaction.pressJunction(junction.key)}
            onLostCapture={interaction.cancelGesture}
          />
        ))}
        {preview && (
          <div className="canvas-landing" data-canvas-landing={preview.kind} data-refused={preview.refused ? "" : undefined} style={{ left: preview.rect.x, top: preview.rect.y, width: preview.rect.w, height: preview.rect.h, zIndex: roster.length + 1 }}>
            {!preview.refused && <EdgeGlow />}
            <div className={preview.refused ? "dock-drop-caption" : "sr-only"}>
              <span>{preview.label}</span>
              {preview.sub && <span className="dock-drop-sub">{preview.sub}</span>}
            </div>
          </div>
        )}
        {interaction.dragging && <div className="canvas-input-shield" data-cursor={interaction.dragCursor ?? undefined} aria-hidden="true" />}
      </div>
    </div>
  );
}
