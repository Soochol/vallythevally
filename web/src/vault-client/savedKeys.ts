import { useQuery } from "@tanstack/react-query";
import { browserDeviceSigner } from "../feed/ticket";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { brokerMenuAvailable } from "./config";
import { fetchBlob } from "./sync";

const SAVED_KEYS_CACHE_MS = 10 * 60_000;

export const savedKeysQueryKey = (account: string) => ["vault-sync", "saved", account] as const;

export type SavedKeysAnswer = "none" | "saved" | "failed";

export interface SavedKeys {
  readonly state: "checking" | SavedKeysAnswer;
  readonly rechecking: boolean;
  readonly recheck: () => void;
}

async function askSavedKeys(): Promise<SavedKeysAnswer> {
  try {
    return (await fetchBlob(browserDeviceSigner())) === null ? "none" : "saved";
  } catch {
    return "failed";
  }
}

export function useSavedKeys(): SavedKeys {
  const account = useAccountStore((state) => (state.status?.state === "signed_in" && state.status.accountId !== "" ? state.status.accountId : null));
  const vaultEmpty = useKeyPresenceStore((state) => state.vault.type === "keys" && state.vault.count === 0);
  const enabled = account !== null && vaultEmpty && brokerMenuAvailable();
  const { data, isFetching, refetch } = useQuery({
    queryKey: savedKeysQueryKey(account ?? ""),
    queryFn: askSavedKeys,
    enabled,
    staleTime: (query) => (query.state.data === "none" ? 0 : SAVED_KEYS_CACHE_MS),
    gcTime: SAVED_KEYS_CACHE_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    state: enabled ? (data ?? "checking") : "none",
    rechecking: isFetching,
    recheck: () => void refetch(),
  };
}
