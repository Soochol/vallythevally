import { menuOfDetail } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import type { VaultLocation } from "../../vault-client/config";
import { KEY_RESTORED_TOAST, SAVED_KEYS_RESET_TOAST } from "../../vault-client/directFeedCopy";
import { openSystemSettings } from "../system-settings/open";
import { VaultDetailFrame } from "./VaultDetailFrame";

function finish(toast: string) {
  openSystemSettings(menuOfDetail["key-restore"]);
  useSelectionStore.getState().showToast(toast);
}

export function KeyRestoreDetail({ vault }: { vault: VaultLocation }) {
  return <VaultDetailFrame vault={vault} view={{ kind: "restore" }} onRestored={() => finish(KEY_RESTORED_TOAST)} onSavedKeysReset={() => finish(SAVED_KEYS_RESET_TOAST)} />;
}
