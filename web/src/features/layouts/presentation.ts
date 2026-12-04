import { flushSync } from "react-dom";
import { create } from "zustand";
import type { LayoutPresetId } from "../../layout/presets";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useCoachStore } from "../coach/coachStore";
import { confirmAction } from "../overlay/Confirm";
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
  async select(id: string) {
    if (!available()) return;
    useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
    try { await layoutCommands.open(id); }
    catch (error) { showLayoutError(error); }
    finally { close(); }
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
