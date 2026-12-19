import { flushSync } from "react-dom";
import { create } from "zustand";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutInput } from "../../api/generated/LayoutInput";
import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { ApiRequestError, deleteJson, putJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { fetchLayout, fetchLayouts, layoutPath } from "../../api/userData";
import { tidyCanvas } from "../workspace/canvasCommands";
import { defaultDock } from "../../layout/dock/fit";
import { layoutFromPreset, presetById, type LayoutPresetId } from "../../layout/presets";
import { layoutAutosave } from "../../persist/autosave";
import { clearBrokerBoardScopes, writeBrokerBoardScopes } from "../../persist/brokerBoardScopes";
import { clearGroupSymbols, writeGroupSymbols } from "../../persist/groupSymbols";
import { restoreLayout, type RestoredLayout } from "../../persist/restore";
import { useWatchlistStore } from "../../stores/watchlist";
import { clearUnsaved, readUnsaved } from "../../persist/unsaved";
import { useDrawingSession } from "../../stores/drawingSession";
import { clearActiveWindow } from "../../stores/activeWindow";
import { useLayoutStore, chartWindows, windowRefs } from "../../stores/layout";
import { toWireWindow } from "../../persist/windowStates";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { clearSimilarMirror } from "../../stores/similar";
import { useUiStore } from "../../stores/ui";
import { useIndicatorPreview } from "../indicator-command/preview";

interface LayoutMenuState {
  phase: "ready" | "busy";
  layouts: LayoutSummary[];
}

export const useLayoutsStore = create<LayoutMenuState>()(() => ({ phase: "ready", layouts: [] }));

export function layoutNameProblem(input: string, layouts: readonly LayoutSummary[], ownId?: string): string | null {
  const name = input.trim();
  if ([...name].length < 1 || [...name].length > 20) return "레이아웃 이름은 앞뒤 공백을 빼고 1~20자여야 합니다";
  if (layouts.some((layout) => layout.id !== ownId && layout.name === name)) return "같은 이름의 레이아웃이 있습니다";
  return null;
}

export function nextPresetLayoutName(baseName: string, layouts: readonly LayoutSummary[]): string {
  const taken = new Set(layouts.map((layout) => layout.name));
  const trimmed = baseName.trim();
  if (!taken.has(trimmed)) return trimmed;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tail = ` ${suffix}`;
    const head = [...trimmed].slice(0, 20 - [...tail].length).join("");
    const candidate = `${head}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  return trimmed;
}

export const showLayoutError = (error: unknown) => useSelectionStore.getState().showToast(error instanceof Error ? error.message : String(error));

function install(next: RestoredLayout) {
  const autosave = layoutAutosave();
  flushSync(() => usePersistStore.getState().setPhase({ kind: "restoring" }));
  clearActiveWindow();
  useSelectionStore.setState({ activeCell: chartWindows(next.layout)[0]!.id, hoveredCell: null, dialog: null, chartPop: null, toast: null });
  useDrawingSession.getState().clearCells();
  useIndicatorPreview.setState({ current: null });
  useLayoutStore.getState().load(next.layout);
  autosave.replaceLayout(next.layout, next.revision, next.serverCharts);
  clearUnsaved("layout", next.serverRevision, layoutPath(next.layout.id));
  useUiStore.getState().setLastLayoutId(next.layout.id);
  if (next.dirty) autosave.savers.layout.changed();
  usePersistStore.getState().setPhase({ kind: "ready" });
}

export interface LayoutCommandsDeps {
  list: typeof fetchLayouts;
  get: typeof fetchLayout;
  put(layout: LayoutInput): Promise<Layout>;
  delete(id: string): Promise<void>;
  restore(stored: Layout): Promise<RestoredLayout>;
  install(next: RestoredLayout): void;
  uuid(): string;
}

export function createLayoutCommands(deps: LayoutCommandsDeps) {
  let pendingDelete: { id: string; next: RestoredLayout; resume(): void } | null = null;
  const refresh = async () => {
    const layouts = await deps.list();
    useLayoutsStore.setState({ layouts });
    return layouts;
  };
  const afterMutation = async () => {
    try { await refresh(); }
    catch (error) { showLayoutError(`레이아웃 변경은 저장했지만 목록을 새로 읽지 못했습니다. ${error instanceof Error ? error.message : String(error)}`); }
  };
  const finishDeletion = async (pending: NonNullable<typeof pendingDelete>) => {
    pendingDelete = null;
    clearUnsaved("layout", Number.MAX_SAFE_INTEGER, layoutPath(pending.id));
    clearGroupSymbols(pending.id);
    clearBrokerBoardScopes(pending.id);
    clearSimilarMirror(pending.id);
    deps.install(pending.next);
    await afterMutation();
  };
  const reconcileDeletion = async () => {
    const pending = pendingDelete;
    if (!pending) return false;
    try { await deps.get(pending.id); }
    catch (error) {
      if (error instanceof ApiRequestError && error.code === "not_found") {
        await finishDeletion(pending);
        return true;
      }
      throw new Error(`레이아웃 지우기 결과를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요. ${error instanceof Error ? error.message : String(error)}`);
    }
    pendingDelete = null;
    pending.resume();
    return false;
  };
  const run = async (work: () => Promise<void>) => {
    if (useLayoutsStore.getState().phase !== "ready" || usePersistStore.getState().phase.kind !== "ready") return;
    useLayoutsStore.setState({ phase: "busy" });
    try {
      if (pendingDelete && await reconcileDeletion()) return;
      await work();
    } finally {
      useLayoutsStore.setState({ phase: "ready" });
    }
  };
  const name = (input: string, ownId?: string) => {
    const problem = layoutNameProblem(input, useLayoutsStore.getState().layouts, ownId);
    if (problem) throw new Error(problem);
    return input.trim();
  };
  return {
    refresh: () => run(async () => { await refresh(); }),
    open: (id: string) => run(async () => {
      if (useLayoutStore.getState().layout.id === id) return;
      const saver = layoutAutosave().savers.layout;
      await saver.save();
      const next = await deps.restore(await deps.get(id));
      await saver.saveAndSuspend();
      deps.install(next);
    }),
    saveAs: (input: string) => run(async () => {
      const nextName = name(input);
      const saver = layoutAutosave().savers.layout;
      await saver.save();
      const { layout: snapshot, groupSymbols: snapshotGroupSymbols } = useLayoutStore.getState();
      const saved = await deps.put({ ...snapshot, windows: snapshot.windows.map(toWireWindow), id: deps.uuid(), name: nextName, revision: Date.now() });
      try {
        const next = await deps.restore(saved);
        await saver.saveAndSuspend();
        writeGroupSymbols(next.layout, snapshotGroupSymbols);
        writeBrokerBoardScopes({ ...snapshot, id: next.layout.id });
        deps.install(next);
      } finally { await afterMutation(); }
    }),
    createFromPreset: (presetId: LayoutPresetId) => run(async () => {
      const preset = presetById(presetId);
      const saver = layoutAutosave().savers.layout;
      await saver.save();
      const nextName = nextPresetLayoutName(preset.name, await refresh());
      const draft = layoutFromPreset(preset, deps.uuid(), nextName, useUiStore.getState().prefs.chartPeriodTemplates);
      const saved = await deps.put({ ...draft, windows: draft.windows.map(toWireWindow), revision: Date.now() });
      try {
        const next = await deps.restore(saved);
        await saver.saveAndSuspend();
        deps.install(next);
      } finally { await afterMutation(); }
    }),
    rename: (input: string) => run(async () => {
      const nextName = name(input, useLayoutStore.getState().layout.id);
      const saver = layoutAutosave().savers.layout;
      await saver.saveAndSuspend();
      try {
        const snapshot = useLayoutStore.getState().layout;
        const latest = await deps.get(snapshot.id);
        const saved = await deps.put({ ...snapshot, windows: snapshot.windows.map(toWireWindow), name: nextName, revision: Math.max(Date.now(), latest.revision + 1) });
        saver.advanceRevision(saved.revision);
        useLayoutStore.getState().rename(nextName);
      } finally { saver.resume(); }
      await afterMutation();
    }),
    delete: () => run(async () => {
      const id = useLayoutStore.getState().layout.id;
      const layouts = await refresh();
      const first = layouts.find((layout) => layout.id !== id);
      if (!first) throw new Error("레이아웃은 하나 이상 있어야 합니다");
      const saver = layoutAutosave().savers.layout;
      await saver.save();
      const next = await deps.restore(await deps.get(first.id));
      await saver.saveAndSuspend();
      const pending = { id, next, resume: () => saver.resume() };
      pendingDelete = pending;
      try { await deps.delete(id); }
      catch (error) {
        if (await reconcileDeletion()) return;
        throw error;
      }
      await finishDeletion(pending);
    }),
    resetPlacement: () => {
      if (useLayoutsStore.getState().phase !== "ready") return;
      if (useUiStore.getState().prefs.placementMode === "canvas" && useLayoutStore.getState().canvasArea) { tidyCanvas(); return; }
      const { layout, arrange } = useLayoutStore.getState();
      arrange({ windows: layout.windows, placement: { ...layout.placement, dock: defaultDock(windowRefs(layout.windows)) } });
    },
  };
}

export const layoutCommands = createLayoutCommands({
  list: () => withReadRetry((s) => fetchLayouts(s)),
  get: (id) => withReadRetry((s) => fetchLayout(id, s)),
  put: (body) => putJson<Layout>(layoutPath(body.id), body),
  delete: (id) => deleteJson(layoutPath(id)),
  restore: (stored) => restoreLayout(stored, { unsaved: readUnsaved }, useWatchlistStore.getState().lists),
  install, uuid: () => crypto.randomUUID(),
});
