import { menuOfDetail } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import type { VaultLocation } from "../../vault-client/config";
import { openSystemSettings } from "../system-settings/open";
import { useLeaveWithoutKeys } from "./useLeaveWithoutKeys";
import { VaultDetailFrame } from "./VaultDetailFrame";

const backToBroker = () => openSystemSettings(menuOfDetail.account);

export function AccountDetail({ vault, keyId }: { vault: VaultLocation; keyId: string }) {
  useLeaveWithoutKeys("account");
  const broker = useKeyPresenceStore((state) => state.keys.find((key) => key.id === keyId)?.broker ?? state.appOnlyAccounts.find((item) => item.id === keyId)?.broker ?? null);
  if (broker === null) return null;
  return <VaultDetailFrame vault={vault} view={{ kind: "key", key: keyId }} onKeyChanged={backToBroker} />;
}
