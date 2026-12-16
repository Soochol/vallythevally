import { useAccountStore } from "../../stores/account";
import { rememberedVersion } from "../../vault-client/sync";

export function useSyncSavedVersion(): number | null {
  const accountId = useAccountStore((state) => (state.status?.state === "signed_in" && state.status.accountId !== "" ? state.status.accountId : null));
  return accountId === null ? null : rememberedVersion(accountId);
}
