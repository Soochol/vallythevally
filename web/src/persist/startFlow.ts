import type { AccountStatus } from "../api/accountTypes";

export type SetupLifecycle = "waiting" | "running" | "suspended";
export type StartStep = "boot" | "suspend" | "switch" | "reload" | "none";

export const opensSetup = (status: AccountStatus) => status.state === "local_only" || status.state === "signed_in";

const isAnotherAccount = (status: AccountStatus, screenAccount: string | null) =>
  status.state === "signed_in" && status.accountId !== "" && screenAccount !== null && status.accountId !== screenAccount;

export function stepFor(lifecycle: SetupLifecycle, status: AccountStatus, screenAccount: string | null): StartStep {
  const open = opensSetup(status);
  if (lifecycle === "waiting") return open ? "boot" : "none";
  if (lifecycle === "running") {
    if (!open) return "suspend";
    return isAnotherAccount(status, screenAccount) ? "switch" : "none";
  }
  return open ? "reload" : "none";
}
