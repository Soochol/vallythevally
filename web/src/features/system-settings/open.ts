import { placeOfTarget, type SettingsTarget } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";

export function openSystemSettings(target?: SettingsTarget): void {
  useSelectionStore.getState().openSystemSettings(placeOfTarget(target));
}
