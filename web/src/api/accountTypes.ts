import type { LoginProvider } from "./generated/contract/LoginProvider";
import type { UnixSeconds } from "./generated/UnixSeconds";

export type AccountProvider = LoginProvider;

export type ExternalProvider = Exclude<AccountProvider, "email">;

export type SyncState = { state: "running" };

export type SyncStatus = {
  lastSuccessAt: UnixSeconds | null;
  pendingDocuments: number;
  refusedDocuments: number;
  lastError: string | null;
} & SyncState;

export type AccountStatus =
  | { state: "local_only" }
  | { state: "signed_out" }
  | {
      state: "signed_in";
      provider: AccountProvider;
      accountId: string;
      signedInAt: UnixSeconds;
      sync: SyncStatus;
    };
