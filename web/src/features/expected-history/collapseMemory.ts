import { useCallback, useSyncExternalStore } from "react";

const MAX_REMEMBERED_SESSIONS = 200;

const collapsedKeys = new Set<string>();
const listeners = new Set<() => void>();

function memoryKey(windowId: string, sessionKey: string): string {
  return `${windowId}::${sessionKey}`;
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function isSessionCollapsed(windowId: string, sessionKey: string): boolean {
  return collapsedKeys.has(memoryKey(windowId, sessionKey));
}

export function setSessionCollapsed(windowId: string, sessionKey: string, collapsed: boolean): void {
  const key = memoryKey(windowId, sessionKey);
  const had = collapsedKeys.has(key);
  if (collapsed) {
    if (had) return;
    collapsedKeys.add(key);
    while (collapsedKeys.size > MAX_REMEMBERED_SESSIONS) {
      const oldest = collapsedKeys.values().next().value;
      if (oldest === undefined) break;
      collapsedKeys.delete(oldest);
    }
    notify();
    return;
  }
  if (!had) return;
  collapsedKeys.delete(key);
  notify();
}

export function toggleSessionCollapsed(windowId: string, sessionKey: string): void {
  setSessionCollapsed(windowId, sessionKey, !isSessionCollapsed(windowId, sessionKey));
}

export function subscribeCollapseMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearCollapseMemory(): void {
  if (collapsedKeys.size === 0) return;
  collapsedKeys.clear();
  notify();
}

export function useSessionCollapseMemory(
  windowId: string,
  sessionKey: string | null,
): {
  readonly collapsed: boolean;
  readonly setCollapsed: (next: boolean) => void;
  readonly toggleCollapsed: () => void;
} {
  const collapsed = useSyncExternalStore(
    subscribeCollapseMemory,
    () => (sessionKey !== null ? isSessionCollapsed(windowId, sessionKey) : false),
  );

  const setCollapsed = useCallback(
    (next: boolean) => {
      if (sessionKey === null) return;
      setSessionCollapsed(windowId, sessionKey, next);
    },
    [windowId, sessionKey],
  );

  const toggleCollapsed = useCallback(() => {
    if (sessionKey === null) return;
    toggleSessionCollapsed(windowId, sessionKey);
  }, [windowId, sessionKey]);

  return { collapsed, setCollapsed, toggleCollapsed };
}
