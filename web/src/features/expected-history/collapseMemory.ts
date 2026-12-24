import { useCallback, useSyncExternalStore } from "react";
import { deviceStorage } from "../../lib/deviceStorage";
import type { ActiveExpectedSession } from "./model";

export const AUCTION_FOLDED_KEY = "tikk.auctionPanelFolded";
const MAX_REMEMBERED_SESSIONS = 200;

export type FoldableSession = Pick<ActiveExpectedSession, "kind" | "sessionKey">;

const collapsedViKeys = new Set<string>();
let auctionFolded: boolean | null = null;
const listeners = new Set<() => void>();

const viKey = (windowId: string, session: FoldableSession): string => `${windowId}::${session.sessionKey}`;

function readAuctionFolded(): boolean {
  try {
    return deviceStorage()?.getItem(AUCTION_FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveAuctionFolded(folded: boolean): void {
  auctionFolded = folded;
  try {
    if (folded) deviceStorage()?.setItem(AUCTION_FOLDED_KEY, "1");
    else deviceStorage()?.removeItem(AUCTION_FOLDED_KEY);
  } catch {
    return;
  }
}

function saveViCollapsed(key: string, collapsed: boolean): void {
  if (!collapsed) {
    collapsedViKeys.delete(key);
    return;
  }
  collapsedViKeys.add(key);
  while (collapsedViKeys.size > MAX_REMEMBERED_SESSIONS) {
    const oldest = collapsedViKeys.values().next().value;
    if (oldest === undefined) break;
    collapsedViKeys.delete(oldest);
  }
}

export function isSessionCollapsed(windowId: string, session: FoldableSession): boolean {
  if (session.kind === "vi") return collapsedViKeys.has(viKey(windowId, session));
  auctionFolded ??= readAuctionFolded();
  return auctionFolded;
}

export function toggleSessionCollapsed(windowId: string, session: FoldableSession): void {
  const collapsed = !isSessionCollapsed(windowId, session);
  if (session.kind === "vi") saveViCollapsed(viKey(windowId, session), collapsed);
  else saveAuctionFolded(collapsed);
  for (const listener of listeners) listener();
}

function subscribeCollapseMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function forgetLoadedCollapse(): void {
  collapsedViKeys.clear();
  auctionFolded = null;
}

export function useSessionCollapseMemory(
  windowId: string,
  session: FoldableSession | null,
): {
  readonly collapsed: boolean;
  readonly toggleCollapsed: () => void;
} {
  const collapsed = useSyncExternalStore(
    subscribeCollapseMemory,
    () => session !== null && isSessionCollapsed(windowId, session),
  );
  const kind = session?.kind ?? null;
  const sessionKey = session?.sessionKey ?? null;
  const toggleCollapsed = useCallback(() => {
    if (kind === null || sessionKey === null) return;
    toggleSessionCollapsed(windowId, { kind, sessionKey });
  }, [windowId, kind, sessionKey]);

  return { collapsed, toggleCollapsed };
}
