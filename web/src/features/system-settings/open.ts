import { placeOfTarget, type SettingsTarget } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";

export function openSystemSettings(target?: SettingsTarget): void {
  if (!passVisitorGate("settings")) return;
  useSelectionStore.getState().openSystemSettings(placeOfTarget(target));
}
