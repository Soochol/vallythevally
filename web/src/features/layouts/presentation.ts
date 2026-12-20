import { flushSync } from "react-dom";
import { create } from "zustand";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutPresetId } from "../../layout/presets";
import type { LayoutSaveResult } from "../../persist/autosave";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { useCoachStore } from "../coach/coachStore";
import { confirmAction, confirmChoice } from "../overlay/Confirm";
import { layoutCommands, layoutNameProblem, showLayoutError, useLayoutsStore } from "./controller";

export type LayoutNaming = { operation: "saveAs" | "rename"; value: string; error: string | null };
export type Surface =
  | { kind: "closed" }
  | { kind: "menu"; naming: LayoutNaming | null }
  | { kind: "confirming" };

const LAYOUT_DELETE_EFFECT = "창 배치와 이 레이아웃에만 그린 드로잉이 함께 지워집니다. 되돌릴 수 없습니다";
type FocusRequest = { revision: number; target: "trigger" | "name" | "menu" };

export const useLayoutMenuPresentation = create<{ surface: Surface; focus: FocusRequest | null }>()(() => ({ surface: { kind: "closed" }, focus: null }));

let focusRevision = 0;
function focus(surface: Surface, target: FocusRequest["target"]) {
  useLayoutMenuPresentation.setState({ surface, focus: { revision: ++focusRevision, target } });
}
function available() {
  return useLayoutsStore.getState().phase === "ready" && usePersistStore.getState().phase.kind === "ready";
}
function handoff() {
  flushSync(() => focus({ kind: "closed" }, "trigger"));
}
function close() {
  focus({ kind: "closed" }, "trigger");
}
function rejectName(naming: LayoutNaming, error: unknown) {
  focus({ kind: "menu", naming: { ...naming, error: error instanceof Error ? error.message : String(error) } }, "name");
}

async function resolveConflict(server: Layout, afterForceSaved?: () => Promise<void>): Promise<void> {
  const choice = await confirmChoice({
    title: "다른 곳에서 먼저 저장한 레이아웃이 있습니다",
    detail: ["이 브라우저의 초안으로 덮어쓰거나, 서버에 저장된 최신 판을 열 수 있습니다."],
    choices: [
      { id: "cancel", label: "취소", tone: "default" },
      { id: "server", label: "서버 판 열기", tone: "default" },
      { id: "overwrite", label: "덮어쓰기", tone: "primary" },
    ],
    cancelId: "cancel",
  });
  if (choice === "overwrite") {
    const forced = await layoutCommands.save({ force: true });
    if (forced.kind === "failed") {
      showLayoutError(forced.message);
      return;
    }
    if ((forced.kind === "saved" || forced.kind === "noop") && afterForceSaved) {
      await afterForceSaved();
    }
  } else if (choice === "server") {
    await layoutCommands.loadServerVersion(server);
  }
}

async function handleSaveProblem(
  result: Exclude<LayoutSaveResult, { readonly kind: "saved" | "noop" }>,
  options?: { readonly afterForceSaved?: () => Promise<void>; readonly manageSurface?: boolean },
): Promise<void> {
  if (result.kind === "failed") {
    showLayoutError(result.message);
    return;
  }
  if (!options?.manageSurface) {
    await resolveConflict(result.server, options?.afterForceSaved);
    return;
  }
  const menuOpen = useLayoutMenuPresentation.getState().surface.kind === "menu";
  if (menuOpen) handoff();
  useLayoutMenuPresentation.setState({ surface: { kind: "confirming" }, focus: null });
  try {
    await resolveConflict(result.server, options?.afterForceSaved);
  } finally {
    if (menuOpen) close();
    else useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
  }
}

export function acknowledgeLayoutMenuFocus(revision: number) {
  if (useLayoutMenuPresentation.getState().focus?.revision === revision) useLayoutMenuPresentation.setState({ focus: null });
}

export const layoutMenu = {
  async toggle() {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind === "menu") { layoutMenu.dismissMenu(); return; }
    if (surface.kind !== "closed" || !available()) return;
    try {
      await layoutCommands.refresh();
      useLayoutMenuPresentation.setState({ surface: { kind: "menu", naming: null }, focus: null });
    } catch (error) { showLayoutError(error); close(); }
  },
  dismissMenu() {
    if (useLayoutMenuPresentation.getState().surface.kind === "menu" && useLayoutsStore.getState().phase === "ready") {
      useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
    }
  },
  async save() {
    if (!available()) return;
    const isDirty = useLayoutStore.getState().dirty;
    const isFailed = usePersistStore.getState().saves.layout.kind === "failed";
    if (!isDirty && !isFailed) {
      useSelectionStore.getState().showToast("바뀐 것이 없습니다");
      return;
    }
    try {
      const result = await layoutCommands.save();
      if (result.kind === "saved") {
        if (useLayoutMenuPresentation.getState().surface.kind === "menu") {
          focus({ kind: "menu", naming: null }, "menu");
        }
      } else if (result.kind !== "noop") {
        await handleSaveProblem(result, { manageSurface: true });
      }
    } catch (error) {
      showLayoutError(error);
    }
  },
  revert() {
    if (!available()) return;
    layoutCommands.revert();
    if (useLayoutMenuPresentation.getState().surface.kind === "menu") {
      focus({ kind: "menu", naming: null }, "menu");
    }
  },
  async select(id: string) {
    if (!available()) return;
    const current = useLayoutStore.getState();
    if (current.layout.id === id) {
      close();
      return;
    }
    if (!current.dirty) {
      useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
      try { await layoutCommands.open(id); }
      catch (error) { showLayoutError(error); }
      finally { close(); }
      return;
    }
    const targetName = useLayoutsStore.getState().layouts.find((entry) => entry.id === id)?.name ?? "다른 레이아웃";
    handoff();
    useLayoutMenuPresentation.setState({ surface: { kind: "confirming" }, focus: null });
    try {
      const choice = await confirmChoice({
        title: "저장하지 않은 변경이 있습니다",
        detail: [`“${current.layout.name}”에 저장하지 않은 변경이 있습니다. “${targetName}” 레이아웃으로 바꾸기 전에 어떻게 할까요?`],
        choices: [
          { id: "cancel", label: "취소", tone: "default" },
          { id: "discard", label: "저장 안 하고 바꾸기", tone: "default" },
          { id: "save", label: "저장하고 바꾸기", tone: "primary" },
        ],
        cancelId: "cancel",
      });
      if (choice === "cancel") return;
      if (choice === "discard") {
        await layoutCommands.open(id, { discardDraft: true });
        return;
      }
      const result = await layoutCommands.save();
      if (result.kind === "saved" || result.kind === "noop") {
        await layoutCommands.open(id);
      } else {
        await handleSaveProblem(result, { afterForceSaved: () => layoutCommands.open(id) });
      }
    } catch (error) {
      showLayoutError(error);
    } finally {
      close();
    }
  },
  async createFromPreset(presetId: LayoutPresetId) {
    if (!available()) return;
    useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
    try {
      await layoutCommands.createFromPreset(presetId);
      useCoachStore.getState().dispatch({ type: "preset_created" });
    }
    catch (error) { showLayoutError(error); }
    finally { close(); }
  },
  startNaming(operation: LayoutNaming["operation"]) {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind !== "menu" || !available()) return;
    const current = useLayoutStore.getState().layout.name;
    focus({ kind: "menu", naming: { operation, value: operation === "rename" ? current : `${current.slice(0, 17)} 사본`, error: null } }, "name");
  },
  changeName(value: string) {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind === "menu" && surface.naming) {
      useLayoutMenuPresentation.setState({ surface: { kind: "menu", naming: { ...surface.naming, value, error: null } } });
    }
  },
  cancelNaming() {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind === "menu" && surface.naming && useLayoutsStore.getState().phase === "ready") {
      focus({ kind: "menu", naming: null }, "menu");
    }
  },
  async submitName() {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind !== "menu" || !surface.naming || !available()) return;
    const { naming } = surface;
    const problem = layoutNameProblem(naming.value, useLayoutsStore.getState().layouts, naming.operation === "rename" ? useLayoutStore.getState().layout.id : undefined);
    if (problem) { rejectName(naming, problem); return; }
    try { await layoutCommands[naming.operation](naming.value); close(); }
    catch (error) { rejectName(naming, error); }
  },
  async confirmDelete() {
    if (!available()) return;
    const name = useLayoutStore.getState().layout.name;
    handoff();
    useLayoutMenuPresentation.setState({ surface: { kind: "confirming" }, focus: null });
    try {
      if (await confirmAction(`${name} 레이아웃을 지웁니다`, { action: "레이아웃 지우기", danger: true, detail: [LAYOUT_DELETE_EFFECT] })) await layoutCommands.delete();
    } catch (error) { showLayoutError(error); }
    finally { close(); }
  },
};
