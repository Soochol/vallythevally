import { useEffect, useReducer, useRef } from "react";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { applyEditorPatch, keepDrawingEditor, revertDrawingEditor } from "../../chart/drawings/liveEditor";
import { textBounds, textFont, textLayout } from "../../chart/drawings/textLayout";
import type { WindowId } from "../../layout/kinds";
import type { DrawingEditor } from "../../stores/drawingSession";
import { Popover } from "../../ui/Popover";
import { OVERLAY_GAP } from "../../ui/position";
import { useDrawingTargets } from "./useDrawingTargets";

const TEXT_EDITOR_FALLBACK = { left: 80, top: 80 } as const;
const TEXT_EDITOR_MIN_WIDTH = 80;

export function DrawingTextEditor({ cellId, editor }: { cellId: WindowId; editor: DrawingEditor }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const surface = surfaceFor(cellId);
  useDrawingTargets(surface);
  const placed = surface?.textShapeOf(editor.draft.id) ?? null;
  const shape = placed?.shape ?? null;
  const waitsForFrame = shape === null;
  const [, showNextFrame] = useReducer((frames: number) => frames + 1, 0);
  useEffect(() => (waitsForFrame ? surface?.onFrame(showNextFrame) : undefined), [surface, waitsForFrame]);
  const spot = () => {
    const host = surface?.host.el.getBoundingClientRect();
    const now = surface?.textShapeOf(editor.original.id) ?? null;
    const box = now === null ? null : textBounds(now.shape, textLayout(now.shape));
    const left = (host?.left ?? 0) + (box?.x1 ?? TEXT_EDITOR_FALLBACK.left);
    const top = (host?.top ?? 0) + (now?.paneTop ?? 0) + (box?.y1 ?? TEXT_EDITOR_FALLBACK.top) - OVERLAY_GAP;
    return { left, right: left, top, bottom: top };
  };
  const paneWidth = surface?.paneBoundsFor(editor.draft).width ?? 500;
  const room = Math.max(TEXT_EDITOR_MIN_WIDTH, paneWidth - (shape?.at.x ?? 0) - OVERLAY_GAP);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <Popover
      data-chart-control
      anchorRect={spot}
      onClose={(reason) => (reason === "escape" ? revertDrawingEditor(cellId) : keepDrawingEditor(cellId))}
      className="draw-text-editor"
    >
      <textarea
        ref={ref}
        aria-label="드로잉 글자"
        placeholder="글자"
        rows={1}
        style={shape ? {
          font: textFont(shape.style),
          lineHeight: 1.2,
          color: drawingColor(shape.style.color),
          padding: shape.box?.padding,
          background: shape.box?.background?.on ? drawingColor("$chart-bg") : undefined,
          maxWidth: Math.min(room, shape.box?.wrapWidth ?? room),
        } : { maxWidth: room }}
        value={editor.draft.text ?? ""}
        onChange={(e) => applyEditorPatch(cellId, { text: e.target.value })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            keepDrawingEditor(cellId);
          }
          if (e.key === "Escape") {
            e.preventDefault();
            revertDrawingEditor(cellId);
          }
        }}
      />
    </Popover>
  );
}
