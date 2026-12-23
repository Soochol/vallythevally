import { useQuery } from "@tanstack/react-query";
import { browserDeviceSigner } from "../feed/ticket";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { brokerMenuAvailable } from "./config";
import { fetchBlob } from "./sync";

const SAVED_KEYS_STALE_MS = 10 * 60_000;

export const savedKeysQueryKey = (account: string) => ["vault-sync", "saved", account] as const;

export type SavedKeys = "checking" | "none" | "saved";

export function useSavedKeys(): SavedKeys {
  const account = useAccountStore((state) => (state.status?.state === "signed_in" && state.status.accountId !== "" ? state.status.accountId : null));
  const vaultEmpty = useKeyPresenceStore((state) => state.vault.type === "keys" && state.vault.count === 0);
  const enabled = account !== null && vaultEmpty && brokerMenuAvailable();
  const { data, isLoading } = useQuery({
    queryKey: savedKeysQueryKey(account ?? ""),
    queryFn: async () => (await fetchBlob(browserDeviceSigner())) !== null,
    enabled,
    staleTime: SAVED_KEYS_STALE_MS,
    gcTime: SAVED_KEYS_STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!enabled) return "none";
  if (isLoading) return "checking";
  return data === true ? "saved" : "none";
}
