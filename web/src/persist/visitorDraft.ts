import type { Layout } from "../api/generated/Layout";
import type { WindowId } from "../layout/kinds";
import { chartWindows, type EditableLayout } from "../stores/layout";
import { buildEditableLayout, readDraftWindows } from "./restore";
import { toUiState, type UiExtra, type UiPrefs } from "./uiState";
import { toWireWindow } from "./windowStates";

const KEY = "vv.visitor.workspace";

export interface VisitorDraft {
  readonly layout: EditableLayout | null;
  readonly activeCell: WindowId | null;
  readonly ui: unknown;
}

const isFields = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function layoutOf(raw: unknown): EditableLayout | null {
  if (!isFields(raw) || typeof raw.id !== "string" || typeof raw.name !== "string" || !isFields(raw.sync) || !isFields(raw.placement)) return null;
  const windows = readDraftWindows(raw.windows);
  return windows && buildEditableLayout({ ...(raw as unknown as Layout), windows }, [], null);
}

export function readVisitorDraft(): VisitorDraft | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isFields(parsed)) return null;
    const layout = layoutOf(parsed.layout);
    const active = layout && chartWindows(layout).find((chart) => chart.id === parsed.activeCell);
    return { layout, activeCell: active?.id ?? null, ui: parsed.ui };
  } catch {
    return null;
  }
}

export function writeVisitorDraft(layout: EditableLayout, activeCell: WindowId, prefs: UiPrefs, extra: UiExtra): void {
  const { id, name, sync, windows, placement } = layout;
  try {
    localStorage.setItem(KEY, JSON.stringify({ layout: { id, name, sync, windows: windows.map(toWireWindow), placement }, activeCell, ui: toUiState(prefs, extra) }));
  } catch {
    return;
  }
}

export function clearVisitorDraft(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    return;
  }
}
