import type { AccountStatus } from "../../api/accountTypes";
import type { ConnectionTone } from "./connectionView";

export interface SyncView {
  label: string;
  tone: ConnectionTone;
}

export function syncView(account: AccountStatus | null): SyncView | null {
  switch (account?.state) {
    case undefined:
    case "local_only":
      return null;
    case "signed_out":
      return { label: "로그인 필요", tone: "red" };
    case "signed_in":
      return { label: "동기화됨", tone: "mint" };
    default: {
      const _exhaustive: never = account;
      return _exhaustive;
    }
  }
}
