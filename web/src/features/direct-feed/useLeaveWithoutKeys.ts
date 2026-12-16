import { useEffect } from "react";
import { menuOfDetail, type SettingsDetail } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { openSystemSettings } from "../system-settings/open";

export function useLeaveWithoutKeys(detail: SettingsDetail["kind"]) {
  const withoutKeys = useKeyPresenceStore((state) => state.engine === "ready" && state.keys.length === 0 && state.appOnlyAccounts.length === 0);
  useEffect(() => {
    if (withoutKeys) openSystemSettings(menuOfDetail[detail]);
  }, [detail, withoutKeys]);
}
