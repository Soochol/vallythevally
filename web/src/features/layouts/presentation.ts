import { flushSync } from "react-dom";
import { create } from "zustand";
import type { LayoutPresetId } from "../../layout/presets";
import { layoutAutosave, type LayoutSaveResult } from "../../persist/autosave";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { confirmAction } from "../overlay/Confirm";
import { releaseMaximization } from "../workspace/canvasRelease";
import { layoutCommands, layoutNameProblem, showLayoutError, useLayoutsStore } from "./controller";
import { dismissLayoutServerNotice, showLayoutServerNotice } from "./serverNotice";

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

const showProblem = (text: string) => showLayoutServerNotice({ kind: "problem", text });

function refocusOpenMenu() {
  if (useLayoutMenuPresentation.getState().surface.kind === "menu") focus({ kind: "menu", naming: null }, "menu");
}

async function confirmOverwrite(): Promise<boolean> {
  const menuOpen = useLayoutMenuPresentation.getState().surface.kind === "menu";
  if (menuOpen) handoff();
  useLayoutMenuPresentation.setState({ surface: { kind: "confirming" }, focus: null });
  try {
    return await confirmAction("다른 PC에서 저장한 배치를 덮어쓸까요?", { action: "덮어쓰기" });
  } finally {
    if (menuOpen) focus({ kind: "menu", naming: null }, "menu");
    else useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
  }
}

function announceSaved({ layout, previous }: Extract<LayoutSaveResult, { kind: "saved" }>) {
  const undo = previous && (() => {
    layoutCommands.undoSave(layout, previous).catch((error: unknown) => showProblem(error instanceof Error ? error.message : String(error)));
  });
  showLayoutServerNotice({ kind: "saved", undo });
  refocusOpenMenu();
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
    if (!available()) return;
    layoutCommands.refresh().catch(showLayoutError);
    layoutCommands.readServerCopy().catch(() => {});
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
      let result = await layoutCommands.save();
      if (result.kind === "conflict" && await confirmOverwrite()) result = await layoutCommands.save({ force: true });
      if (result.kind === "saved") announceSaved(result);
      else if (result.kind === "failed") showLayoutError(result.message);
    } catch (error) {
      showLayoutError(error);
    }
  },
  async loadFromServer() {
    if (!available()) return;
    try {
      const undo = await layoutCommands.loadFromServer();
      if (undo) showLayoutServerNotice({ kind: "loaded", undo });
    } catch {
      showProblem("서버에서 불러오지 못했습니다");
    }
    refocusOpenMenu();
  },
  async select(id: string) {
    if (!available()) return;
    const { layout, dirty } = useLayoutStore.getState();
    if (layout.id === id) {
      close();
      return;
    }
    if (dirty && !layoutAutosave().savers.layout.recordDraft(layout, dirty)) {
      showProblem("이 PC에 저장하지 못했습니다. 서버에 저장한 뒤 바꾸세요");
      return;
    }
    try {
      await layoutCommands.open(id);
      close();
    } catch (error) { showLayoutError(error); }
  },
  async createFromPreset(presetId: LayoutPresetId) {
    if (!available()) return;
    try {
      await layoutCommands.createFromPreset(presetId);
      close();
    } catch (error) { showLayoutError(error); }
  },
  startNaming(operation: LayoutNaming["operation"], { id, name }: LayoutTarget) {
    const { surface } = useLayoutMenuPresentation.getState();
    if (surface.kind !== "menu" || !available()) return;
    dismissLayoutServerNotice();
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
