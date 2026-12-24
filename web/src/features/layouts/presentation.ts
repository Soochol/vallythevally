import { flushSync } from "react-dom";
import { create } from "zustand";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutPresetId } from "../../layout/presets";
import type { LayoutSaveResult } from "../../persist/autosave";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { useCoachStore } from "../coach/coachStore";
import { confirmAction, confirmChoice } from "../overlay/Confirm";
import { releaseMaximization } from "../workspace/canvasRelease";
import { layoutCommands, layoutNameProblem, showLayoutError, useLayoutsStore } from "./controller";

type LayoutTarget = { readonly id: string; readonly name: string };
export type LayoutNaming = { operation: "saveAs" | "copy" | "rename"; target: LayoutTarget; value: string; error: string | null };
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
function canLeaveMenu() {
  const { surface } = useLayoutMenuPresentation.getState();
  return surface.kind === "menu" && (surface.naming === null || useLayoutsStore.getState().phase === "ready");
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
  toggle() {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind === "menu") { layoutMenu.leave(); return; }
    if (surface.kind !== "closed" || usePersistStore.getState().phase.kind === "restoring" || !passVisitorGate("layout")) return;
    releaseMaximization();
    useLayoutMenuPresentation.setState({ surface: { kind: "menu", naming: null }, focus: null });
    if (available()) layoutCommands.refresh().catch(showLayoutError);
  },
  dismissMenu() {
    if (canLeaveMenu()) useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
  },
  leave() {
    if (canLeaveMenu()) close();
  },
  async save() {
    if (!passVisitorGate("layout") || !available()) return;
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
      try {
        await layoutCommands.open(id);
        close();
      } catch (error) { showLayoutError(error); }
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
    try {
      await layoutCommands.createFromPreset(presetId);
      close();
      useCoachStore.getState().dispatch({ type: "preset_created" });
    } catch (error) { showLayoutError(error); }
  },
  startNaming(operation: LayoutNaming["operation"], { id, name }: LayoutTarget) {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind !== "menu" || !available()) return;
    focus({ kind: "menu", naming: { operation, target: { id, name }, value: operation === "rename" ? name : `${name.slice(0, 17)} 사본`, error: null } }, "name");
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
    const problem = layoutNameProblem(naming.value, useLayoutsStore.getState().layouts, naming.operation === "rename" ? naming.target.id : undefined);
    if (problem) { rejectName(naming, problem); return; }
    try {
      if (naming.operation === "saveAs") {
        await layoutCommands.saveAs(naming.value);
        close();
        return;
      }
      if (naming.operation === "rename") await layoutCommands.rename(naming.value, naming.target.id);
      else await layoutCommands.copy(naming.target.id, naming.value);
      focus({ kind: "menu", naming: null }, "menu");
    } catch (error) { rejectName(naming, error); }
  },
  async confirmDelete({ id, name }: LayoutTarget) {
    if (!available()) return;
    const staysOpen = id !== useLayoutStore.getState().layout.id;
    handoff();
    useLayoutMenuPresentation.setState({ surface: { kind: "confirming" }, focus: null });
    try {
      if (await confirmAction(`${name} 레이아웃을 지웁니다`, { action: "레이아웃 지우기", danger: true, detail: [LAYOUT_DELETE_EFFECT] })) await layoutCommands.delete(id);
    } catch (error) { showLayoutError(error); }
    finally {
      if (staysOpen) focus({ kind: "menu", naming: null }, "menu");
      else close();
    }
  },
};
