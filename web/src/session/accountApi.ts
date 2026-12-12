import { readSession } from "./session";
import { isPublicMode } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import type { AccountConfirm } from "../api/generated/AccountConfirm";
import type { AccountLoginRequest } from "../api/generated/AccountLoginRequest";
import type { AccountLoginStart } from "../api/generated/AccountLoginStart";
import type { AccountProvider } from "../api/generated/AccountProvider";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { InitialSyncChoice } from "../api/generated/InitialSyncChoice";
import type { InitialSyncRequest } from "../api/generated/InitialSyncRequest";
import { getJson, sendJson } from "../api/http";

const ACCOUNT = "/api/account";

export async function loadAccount(signal?: AbortSignal): Promise<void> {
  const pushesAtRequest = useAccountStore.getState().pushes;
  const status = isPublicMode() ? await readSession() : await getJson<AccountStatus>(ACCOUNT, signal);
  useAccountStore.getState().receiveSnapshot(status, pushesAtRequest);
}

async function applyStatus(run: () => Promise<AccountStatus>): Promise<void> {
  const pushesAtRequest = useAccountStore.getState().pushes;
  useAccountStore.getState().receiveSnapshot(await run(), pushesAtRequest);
}

const confirmed = (path: string) => applyStatus(() => sendJson<AccountStatus>("POST", path, JSON.stringify({ confirm: true } satisfies AccountConfirm)));

export const startLogin = (provider: AccountProvider) =>
  sendJson<AccountLoginStart>("POST", `${ACCOUNT}/login`, JSON.stringify({ provider } satisfies AccountLoginRequest));
export const logout = () => applyStatus(() => sendJson<AccountStatus>("POST", `${ACCOUNT}/logout`, "{}"));
export const deleteAccount = () => confirmed(`${ACCOUNT}/delete`);
export const replaceLocalSetup = () => confirmed(`${ACCOUNT}/replace-local`);
export const syncNow = () => applyStatus(() => sendJson<AccountStatus>("POST", `${ACCOUNT}/sync`, "{}"));
export const initialSync = (choice: InitialSyncChoice) =>
  applyStatus(() => sendJson<AccountStatus>("POST", `${ACCOUNT}/initial-sync`, JSON.stringify({ choice } satisfies InitialSyncRequest)));
