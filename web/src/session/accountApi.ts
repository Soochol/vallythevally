import { readSession } from "./session";
import { isPublicMode } from "../api/serverMode";
import { useAccountStore } from "../stores/account";

export async function loadAccount(_signal?: AbortSignal): Promise<void> {
  const pushesAtRequest = useAccountStore.getState().pushes;
  const status = isPublicMode() ? await readSession() : { state: "local_only" as const };
  useAccountStore.getState().receiveSnapshot(status, pushesAtRequest);
}
