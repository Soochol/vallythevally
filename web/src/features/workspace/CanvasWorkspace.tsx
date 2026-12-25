import { type Area, listInsetBelowArea } from "../../layout/canvas/geometry";
import { isAlwaysOnTop, rectsForArea, windowLayers } from "../../layout/canvas/arrange";
import { enlargedRects, enlargeShare } from "../../layout/enlarge";
import type { WindowId, WindowRef } from "../../layout/kinds";
import type { CanvasPlacement, Rect } from "../../layout/placement";
import { windowName, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { canvasPanelId, useCanvasInteraction } from "./canvasInteraction";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { WindowFrame } from "./WindowFrame";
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
  const edged = framesWithoutGap(new Map([...drawn].filter(([id]) => id !== carried?.id)), layers);
  return (
    <div className="canvas-workspace">
      <div className="canvas-stage" data-canvas-stage="" data-canvas-dragging={interaction.dragging ? "" : undefined}>
        {windows.map((window) => {
          const alwaysOnTop = isAlwaysOnTop(interaction.shown, window.id);
          const box = drawn.get(window.id)!;
          const chip = carried?.id === window.id ? carried.rect : null;
          const rect = chip ? { ...box, x: chip.x, y: chip.y } : box;
          return (
            <WindowFrame
              key={window.id}
              id={window.id}
              name={windowName(roster, window)}
              rect={rect}
              insetBottom={listInsetBelowArea(window.kind, box, area)}
              layer={chip ? roster.length + 1 : layers.get(window.id) ?? 1}
              carried={chip ?? undefined}
              resizable={!focus && !chip}
              panelId={canvasPanelId(window.id)}
              overflow={WINDOW_KIND_VIEWS[window.kind].content.overflow}
              bindings={interaction.bindings(window)}
              maximized={interaction.maximized === window.id}
              front={frontmost === window.id}
              alwaysOnTop={alwaysOnTop}
              edged={edged.has(window.id)}
              dragging={interaction.movingWindow === window.id}
              active={window.kind === "chart" && active === window.id}
              activeResizeHandle={interaction.activeResize?.window === window.id ? interaction.activeResize.handle : null}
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
        {preview && (
          <div className="canvas-landing" data-canvas-landing={preview.kind} style={{ left: preview.rect.x, top: preview.rect.y, width: preview.rect.w, height: preview.rect.h, zIndex: roster.length + 2 }}>
            <div className="dock-drop-caption">
              <span>{preview.label}</span>
              {preview.sub && <span className="dock-drop-sub">{preview.sub}</span>}
            </div>
          </div>
        )}
        {interaction.dragging && <div className="canvas-input-shield" data-cursor={interaction.dragCursor ?? undefined} aria-hidden="true" />}
        {interaction.guides.x !== null && <div data-canvas-guide="x" className="canvas-guide canvas-guide-x" style={{ left: interaction.guides.x }} />}
        {interaction.guides.y !== null && <div data-canvas-guide="y" className="canvas-guide canvas-guide-y" style={{ top: interaction.guides.y }} />}
      </div>
    </div>
  );
}
