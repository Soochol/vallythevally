import { create } from "zustand";
import type { AccountStatus } from "../api/accountTypes";

interface AccountStore {
  status: AccountStatus | null;
  pushes: number;
  loginFailure: string | null;
  screenAccount: string | null;
  receivePush(status: AccountStatus): void;
  receiveSnapshot(status: AccountStatus, pushesAtRequest: number): void;
  showLoginFailure(text: string | null): void;
}

const firstScreenAccount = (screenAccount: string | null, status: AccountStatus) =>
  screenAccount ?? (status.state === "signed_in" && status.accountId !== "" ? status.accountId : null);

export const useAccountStore = create<AccountStore>()((set) => ({
  status: null,
  pushes: 0,
  loginFailure: null,
  screenAccount: null,
  receivePush: (status) => set((s) => ({ status, pushes: s.pushes + 1, screenAccount: firstScreenAccount(s.screenAccount, status) })),
  receiveSnapshot: (status, pushesAtRequest) =>
    set((s) => (s.pushes === pushesAtRequest ? { status, screenAccount: firstScreenAccount(s.screenAccount, status) } : s)),
  showLoginFailure: (loginFailure) => set({ loginFailure }),
}));
