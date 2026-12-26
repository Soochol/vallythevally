import { visitorLayout } from "../layout/presets";
import { followLastMinute } from "../stores/lastMinute";
import { chartWindows, useLayoutStore } from "../stores/layout";
import { usePersistStore } from "../stores/persist";
import { useSelectionStore } from "../stores/selection";
import { useUiStore } from "../stores/ui";
import { windowWorkspaceSize } from "../layout/windowWorkspaceSize";
import { DEFAULT_UI_PREFS, parseUiState } from "./uiState";
import { readVisitorDraft, writeVisitorDraft } from "./visitorDraft";

function keepInBrowser(): void {
  const write = () => {
    const { prefs, extra } = useUiStore.getState();
    writeVisitorDraft(useLayoutStore.getState().layout, useSelectionStore.getState().activeCell, prefs, extra);
  };
  useLayoutStore.subscribe((state, previous) => {
    if (state.dirty) state.markSaved();
    if (state.layout !== previous.layout) write();
  });
  useSelectionStore.subscribe((state, previous) => {
    if (state.activeCell !== previous.activeCell) write();
  });
  useUiStore.subscribe((state, previous) => {
    if (state.prefs !== previous.prefs || state.extra !== previous.extra) write();
  });
}

export function bootVisitor(): void {
  const { phase, setPhase } = usePersistStore.getState();
  if (phase.kind === "visitor") return;
  if (phase.kind !== "restoring") {
    location.reload();
    return;
  }
  const draft = readVisitorDraft();
  const ui = draft ? parseUiState(draft.ui) : { prefs: DEFAULT_UI_PREFS, extra: {} };
  const layout = draft?.layout ?? visitorLayout(ui.prefs.venue, windowWorkspaceSize());
  useLayoutStore.getState().load(layout, { savedLayout: layout, dirty: false, hasDraft: false });
  useSelectionStore.setState({ activeCell: draft?.activeCell ?? chartWindows(layout)[0]!.id, hoveredCell: null });
  useUiStore.getState().load({ ...ui.prefs, lastLayoutId: layout.id }, ui.extra);
  keepInBrowser();
  followLastMinute();
  setPhase({ kind: "visitor" });
}
