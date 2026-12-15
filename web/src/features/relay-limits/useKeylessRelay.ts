import { useSyncExternalStore } from "react";
import { readFeedHubUrl } from "../../feed/config";
import { ordersRuntime } from "../../orders/start";
import { usePublicMode } from "../../api/serverMode";
import { useDirectUsable } from "../../stores/keyPresence";

let hubEnabled: boolean | undefined;

const relayHubEnabled = (): boolean => (hubEnabled ??= readFeedHubUrl() !== null);

let keyless = false;
let watching = false;
const listeners = new Set<() => void>();

function setKeyless(next: boolean): void {
  if (keyless === next) return;
  keyless = next;
  for (const listener of [...listeners]) listener();
}

function watchGateway(): void {
  if (watching) return;
  watching = true;
  const runtime = ordersRuntime();
  if (runtime === null) return setKeyless(true);
  runtime.client.watchLink((view) => setKeyless(view.link === "no_keys"));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  watchGateway();
  return () => listeners.delete(listener);
}

const subscribeNothing = (): (() => void) => () => {};

export function useKeylessRelay(): boolean {
  const relayed = usePublicMode() && relayHubEnabled();
  const direct = useDirectUsable();
  const gatewayKeyless = useSyncExternalStore(relayed ? subscribe : subscribeNothing, () => relayed && keyless, () => false);
  return gatewayKeyless && !direct;
}
