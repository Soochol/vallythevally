import { useKeyPresenceStore } from "../../stores/keyPresence";
import type { SettingsDetail } from "../../lib/settingsPlace";
import { BUNDLE_IMPORT_TITLE } from "../setup-bundle/types";
import { CONNECT_ACCOUNT_ACTION, KEY_MANAGE_ACTION, KEY_RESTORE_TITLE, SYNC_ACTION } from "../../vault-client/directFeedCopy";

export function useSettingsDetailTitle(detail: SettingsDetail | null): string {
  const alias = useKeyPresenceStore((state) => {
    if (detail?.kind !== "account") return null;
    const keyId = detail.keyId;
    return state.keys.find((key) => key.id === keyId)?.alias ?? state.appOnlyAccounts.find((item) => item.id === keyId)?.alias ?? null;
  });
  switch (detail?.kind) {
    case "account-add":
      return CONNECT_ACCOUNT_ACTION;
    case "key-restore":
      return KEY_RESTORE_TITLE;
    case "account":
      return alias ?? KEY_MANAGE_ACTION;
    case "vault-sync":
      return SYNC_ACTION;
    case "bundle-import":
      return BUNDLE_IMPORT_TITLE;
    case undefined:
      return "";
  }
}
