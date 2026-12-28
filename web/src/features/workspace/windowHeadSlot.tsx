import { type ReactNode, useCallback, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { WindowId } from "../../layout/kinds";

export type WindowHeadSlotKind = "badges" | "tools" | "title" | "inline" | "info";

const slots = new Map<string, HTMLElement>();
const stageSlots = new Map<string, HTMLElement>();
const listeners = new Map<string, Set<() => void>>();

const slotKey = (windowId: WindowId, slot: WindowHeadSlotKind): string => `${windowId}:${slot}`;

function notify(key: string): void {
  const bucket = listeners.get(key);
  if (!bucket) return;
  for (const listener of bucket) listener();
}

function subscribe(key: string, listener: () => void): () => void {
  let bucket = listeners.get(key);
  if (!bucket) {
    bucket = new Set();
    listeners.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    if (bucket.size === 0) listeners.delete(key);
  };
}

export function WindowHeadSlotHost({
  windowId,
  slot,
  stage = false,
}: {
  readonly windowId: WindowId;
  readonly slot: WindowHeadSlotKind;
  readonly stage?: boolean;
}) {
  const key = slotKey(windowId, slot);
  const register = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      const held = stage ? stageSlots : slots;
      held.set(key, node);
      notify(key);
      return () => {
        if (held.get(key) === node) {
          held.delete(key);
          notify(key);
        }
      };
    },
    [key, stage],
  );
  return (
    <span
      ref={register}
      className="window-head-slot"
      data-head-slot={slot}
      onPointerDown={slot === "tools" || slot === "inline" || slot === "info" ? (event) => event.stopPropagation() : undefined}
    />
  );
}

export function useWindowHeadSlot(windowId: WindowId | null, slot: WindowHeadSlotKind): HTMLElement | null {
  const key = windowId === null ? "" : slotKey(windowId, slot);
  return useSyncExternalStore(
    useCallback((listener) => subscribe(key, listener), [key]),
    () => stageSlots.get(key) ?? slots.get(key) ?? null,
    () => null,
  );
}

export function WindowHeadSlot({
  windowId,
  slot,
  children,
}: {
  readonly windowId: WindowId;
  readonly slot: WindowHeadSlotKind;
  readonly children: ReactNode;
}) {
  const target = useWindowHeadSlot(windowId, slot);
  return target === null ? null : createPortal(children, target);
}

export function WindowHeadState({ windowId, text }: { readonly windowId: WindowId | null; readonly text: string }) {
  const target = useWindowHeadSlot(windowId, "info");
  return target === null ? null : createPortal(<span className="window-head-state" data-state={text} aria-hidden="true" />, target);
}

export function WindowHeadOr({
  windowId,
  slot,
  children,
}: {
  readonly windowId: WindowId | null;
  readonly slot: WindowHeadSlotKind;
  readonly children: ReactNode;
}) {
  const target = useWindowHeadSlot(windowId, slot);
  return target === null ? <>{children}</> : createPortal(children, target);
}
