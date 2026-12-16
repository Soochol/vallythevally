import type { VaultLocation } from "../../vault-client/config";
import { VaultDetailFrame } from "./VaultDetailFrame";

export function AccountAddDetail({ vault }: { vault: VaultLocation }) {
  return <VaultDetailFrame vault={vault} view={{ kind: "add" }} />;
}
