import type { UnixSeconds } from "./generated/UnixSeconds";

export type AccountProvider = "google" | "naver";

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
