import { useEffect } from "react";
import { menuOfDetail, type SettingsDetail } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { openSystemSettings } from "../system-settings/open";

export function useLeaveWithoutKeys(detail: SettingsDetail["kind"], keyId?: string) {
  const gone = useKeyPresenceStore((state) => state.engine === "ready" && ![...state.keys, ...state.appOnlyAccounts].some((stored) => keyId === undefined || stored.id === keyId));
  useEffect(() => {
    if (gone) openSystemSettings(menuOfDetail[detail]);
  }, [detail, gone]);
}
