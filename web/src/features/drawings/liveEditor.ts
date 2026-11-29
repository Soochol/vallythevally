import type { DrawingPoint } from "../../api/generated/DrawingPoint";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { sameContent } from "../../chart/drawings/history";
import { reusableStyle } from "../../chart/drawings/objects";
import { toolOf } from "../../chart/drawings/tools";
import type { ToolContext } from "../../chart/drawings/toolSpec";
import type { DrawingBody } from "../../chart/drawings/types";
import type { WindowId } from "../../layout/kinds";
import { cellDrawing, useDrawingSession, type DrawingEditor } from "../../stores/drawingSession";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";

export interface LiveEditorEnv {
  current(symbol: string, id: string): DrawingBody | null;
  commitLive(cellId: WindowId, before: DrawingBody, after: DrawingBody): boolean;
  recordHistory(cellId: WindowId, before: DrawingBody, after: DrawingBody): boolean;
  toolContext(drawing?: DrawingBody): ToolContext | null;
  rememberStyle(tool: DrawingBody["tool"], style: unknown): void;
  showConflict(): void;
  focus(): void;
}

const CONFLICT_MESSAGE = "다른 곳에서 바뀐 드로잉이라 수정하지 않았습니다";

function defaultEnv(cellId: WindowId): LiveEditorEnv | null {
  const surface = surfaceFor(cellId);
  if (!surface) return null;
  return {
    current: (symbol, id) => surface.sync.drawings(symbol).find((d) => d.id === id) ?? null,
    commitLive: (targetCellId, before, after) => surface.sync.commit(targetCellId, [{ kind: "update", before, after }], false),
    recordHistory: (targetCellId, before, after) => surface.sync.recordHistory(targetCellId, [{ kind: "update", before, after }]),
    toolContext: (drawing) => (drawing ? surface.toolContextFor(drawing) : surface.toolContext()),
    rememberStyle: (tool, style) => {
      const ui = useUiStore.getState();
      ui.setDrawingPrefs({ lastStyle: { ...ui.prefs.drawing.lastStyle, [tool]: reusableStyle(style) } });
    },
    showConflict: () => useSelectionStore.getState().showToast(CONFLICT_MESSAGE),
    focus: () => surface.focus(),
  };
}

export function meaningfulText(text: string | null): string | null {
  return text?.trim() ? text : null;
}

export function createDrawingEditor(kind: DrawingEditor["kind"], body: DrawingBody): DrawingEditor {
  return { kind, original: body, draft: body, committed: body };
}

export function applyEditorPatch(cellId: WindowId, patch: Partial<DrawingBody>, env?: LiveEditorEnv): boolean {
  const session = useDrawingSession.getState();
  const editor = cellDrawing(session, cellId).editor;
  if (!editor) return false;
  const nextDraft: DrawingBody = { ...editor.draft, ...patch };
  const nextCommitted: DrawingBody = { ...nextDraft, text: meaningfulText(nextDraft.text) };
  const resolved = env ?? defaultEnv(cellId);
  if (!resolved) {
    session.updateEditor(cellId, (current) => ({ ...current, draft: nextDraft }));
    return false;
  }
  if (sameContent(editor.committed, nextCommitted)) {
    session.updateEditor(cellId, (current) => ({ ...current, draft: nextDraft }));
    return true;
  }
  const live = resolved.current(editor.original.symbol, editor.original.id);
  if (!live || !sameContent(live, editor.committed)) {
    resolved.showConflict();
    session.patchCell(cellId, { editor: null });
    resolved.focus();
    return false;
  }
  const target: DrawingBody = { ...nextCommitted, revision: live.revision };
  const ok = resolved.commitLive(cellId, live, target);
  if (!ok) return false;
  session.updateEditor(cellId, (current) => ({ ...current, draft: nextDraft, committed: target }));
  return true;
}

export function applyEditorPoint(cellId: WindowId, index: number, patch: Partial<DrawingPoint>, env?: LiveEditorEnv): boolean {
  const editor = cellDrawing(useDrawingSession.getState(), cellId).editor;
  if (!editor) return false;
  const current = editor.committed.points[index];
  if (!current) return false;
  const candidate: DrawingPoint = { ...current, ...patch };
  if (!Number.isFinite(candidate.price) || !Number.isSafeInteger(candidate.t)) return false;
  const resolved = env ?? defaultEnv(cellId);
  const setPoint = toolOf(editor.committed.tool)?.setPoint;
  const ctx = resolved?.toolContext(editor.committed) ?? null;
  const points = setPoint && ctx
    ? setPoint(editor.committed.points, index, candidate, ctx)
    : editor.committed.points.map((point, pointIndex) => (pointIndex === index ? candidate : point));
  return applyEditorPatch(cellId, { points }, resolved ?? undefined);
}

export function switchEditorKind(cellId: WindowId, kind: DrawingEditor["kind"]): void {
  useDrawingSession.getState().updateEditor(cellId, (editor) => ({
    ...editor,
    kind,
    draft: { ...editor.draft, text: meaningfulText(editor.draft.text) },
  }));
}

export function keepDrawingEditor(cellId: WindowId, restoreFocus = true, env?: LiveEditorEnv): void {
  const session = useDrawingSession.getState();
  const editor = cellDrawing(session, cellId).editor;
  if (!editor) return;
  session.patchCell(cellId, { editor: null });
  const resolved = env ?? defaultEnv(cellId);
  if (resolved && !sameContent(editor.original, editor.committed)) {
    const live = resolved.current(editor.original.symbol, editor.original.id);
    if (live && sameContent(live, editor.committed)) {
      resolved.recordHistory(cellId, editor.original, editor.committed);
      if (!sameContent(editor.original, { ...editor.original, style: editor.committed.style })) {
        resolved.rememberStyle(editor.committed.tool, editor.committed.style);
      }
    }
  }
  if (restoreFocus) resolved?.focus();
}

export function revertDrawingEditor(cellId: WindowId, env?: LiveEditorEnv): void {
  const session = useDrawingSession.getState();
  const editor = cellDrawing(session, cellId).editor;
  if (!editor) return;
  session.patchCell(cellId, { editor: null });
  const resolved = env ?? defaultEnv(cellId);
  if (!resolved) return;
  const live = resolved.current(editor.original.symbol, editor.original.id);
  if (live && sameContent(live, editor.committed)) {
    if (!sameContent(live, editor.original)) {
      resolved.commitLive(cellId, live, { ...editor.original, revision: live.revision });
    }
  } else if (!sameContent(live, editor.original)) {
    resolved.showConflict();
  }
  resolved.focus();
}
