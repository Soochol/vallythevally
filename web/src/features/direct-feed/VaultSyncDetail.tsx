import type { VaultLocation } from "../../vault-client/config";
import { useLeaveWithoutKeys } from "./useLeaveWithoutKeys";
import { VaultDetailFrame } from "./VaultDetailFrame";

export function VaultSyncDetail({ vault }: { vault: VaultLocation }) {
  useLeaveWithoutKeys("vault-sync");
  return <VaultDetailFrame vault={vault} view={{ kind: "sync" }} />;
}
