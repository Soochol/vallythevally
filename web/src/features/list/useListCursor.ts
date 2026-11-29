import { type KeyboardEvent, type RefObject, useEffect } from "react";

export type ListCursorAction = "up" | "down" | "home" | "end";

export function stepListCursor<T, K extends string>(
  items: readonly T[],
  current: K | null,
  keyOf: (item: T) => K,
  action: ListCursorAction,
): K | null {
  if (items.length === 0) return null;
  if (action === "home") {
    const first = keyOf(items[0]!);
    return first === current ? null : first;
  }
  if (action === "end") {
    const last = keyOf(items[items.length - 1]!);
    return last === current ? null : last;
  }
  const step = action === "down" ? 1 : -1;
  const at = items.findIndex((item) => keyOf(item) === current);
  const next = at < 0 ? (step === 1 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, at + step));
  return next === at ? null : keyOf(items[next]!);
}

const KEY_TO_ACTION: Readonly<Record<string, ListCursorAction>> = {
  ArrowDown: "down",
  ArrowUp: "up",
  Home: "home",
  End: "end",
};

export interface UseListCursorOptions<T, K extends string> {
  readonly items: readonly T[];
  readonly keyOf: (item: T) => K;
  readonly cursor: K | null;
  readonly onCursor: (key: K) => void;
  readonly onActivate: (item: T) => void;
  readonly onContextMenu?: (item: T, rect: DOMRect) => void;
  readonly container: RefObject<HTMLElement | null>;
  readonly rowSelector?: string;
  readonly rowAttribute?: string;
}

export interface ListCursorBindings {
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly keyShortcuts: string;
}

export function useListCursor<T, K extends string>({
  items,
  keyOf,
  cursor,
  onCursor,
  onActivate,
  onContextMenu,
  container,
  rowSelector = "[data-code]",
  rowAttribute = "data-code",
}: UseListCursorOptions<T, K>): ListCursorBindings {
  const findRowElement = (key: K): HTMLElement | null => {
    const root = container.current;
    if (!root) return null;
    for (const candidate of root.querySelectorAll<HTMLElement>(rowSelector)) {
      if (candidate.getAttribute(rowAttribute) === key) return candidate;
    }
    return null;
  };

  useEffect(() => {
    if (cursor === null) return;
    findRowElement(cursor)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (onContextMenu && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
      if (cursor === null) return;
      const item = items.find((candidate) => keyOf(candidate) === cursor);
      const element = findRowElement(cursor);
      if (!item || !element) return;
      event.preventDefault();
      onContextMenu(item, element.getBoundingClientRect());
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const action = KEY_TO_ACTION[event.key];
    if (action !== undefined) {
      event.preventDefault();
      const next = stepListCursor(items, cursor, keyOf, action);
      if (next !== null) onCursor(next);
      return;
    }
    if (event.key === "Enter") {
      const item = items.find((candidate) => keyOf(candidate) === cursor);
      if (item !== undefined) {
        event.preventDefault();
        onActivate(item);
      }
    }
  };

  const keyShortcuts = onContextMenu ? "ArrowUp ArrowDown Home End Enter Shift+F10" : "ArrowUp ArrowDown Home End Enter";
  return { onKeyDown, keyShortcuts };
}
