import { useQuery } from "@tanstack/react-query";
import { readSession } from "../session/session";
import { useAccountStore } from "../stores/account";

const VAULT_SYNC_SESSION_KEY = ["vault-sync", "session"] as const;

export interface SyncAccount {
  readonly account: string | null;
  readonly checked: boolean;
}

export function useSyncAccount(): SyncAccount {
  const status = useAccountStore((state) => state.status);
  const identity = status === null ? "unknown" : status.state === "signed_in" ? `${status.provider}:${status.accountId}:${status.signedInAt}` : status.state;
  const session = useQuery({ queryKey: [...VAULT_SYNC_SESSION_KEY, identity], queryFn: () => readSession(), staleTime: 0, gcTime: 0 });
  const account = session.data?.state === "signed_in" && session.data.accountId !== "" ? session.data.accountId : null;
  return { account, checked: !session.isPending };
}
