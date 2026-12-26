import type { VisitorAccess } from "../api/generated/contract/VisitorAccess";
import { getJson } from "../api/http";
import { SERVER_MODE_PATH, tryParseServerModePayload, useServerModeStore } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import { isVisitor } from "../stores/persist";
import { SERVER_MODE_TIMEOUT_MS } from "./serverModeLoad";

export const VISITOR_ACCESS_WATCH_MS = 30_000;

type ReadMode = (signal: AbortSignal) => Promise<unknown>;

const readFromServer: ReadMode = (signal) => getJson<unknown>(SERVER_MODE_PATH, signal);

const isSignedOut = (): boolean => isVisitor() || useAccountStore.getState().status?.state === "signed_out";

async function accessOrUnknown(read: ReadMode): Promise<VisitorAccess | null> {
  try {
    return tryParseServerModePayload(await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS)))?.visitorAccess ?? null;
  } catch {
    return null;
  }
}

export function startVisitorAccessWatch(onChange: () => void, read: ReadMode = readFromServer): () => void {
  let asking = false;
  let stopped = false;

  const ask = async () => {
    if (asking || !isSignedOut()) return;
    asking = true;
    const visitorAccess = await accessOrUnknown(read);
    asking = false;
    if (!stopped && visitorAccess !== null && isSignedOut()) useServerModeStore.setState({ visitorAccess });
  };

  const onVisibility = () => {
    if (document.visibilityState === "visible") void ask();
  };

  const timer = setInterval(() => void ask(), VISITOR_ACCESS_WATCH_MS);
  document.addEventListener("visibilitychange", onVisibility);
  const unsubscribe = useServerModeStore.subscribe((state, previous) => {
    if (state.visitorAccess !== previous.visitorAccess && isVisitor()) onChange();
  });

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
  };
}
