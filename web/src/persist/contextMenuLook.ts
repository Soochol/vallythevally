import { useSyncExternalStore } from "react";

export type ContextMenuLook = "current" | "invert" | "magnify";

export const CONTEXT_MENU_LOOK_KEY = "vally.contextMenuLook";

export const DEFAULT_CONTEXT_MENU_LOOK: ContextMenuLook = "magnify";

export const CONTEXT_MENU_LOOKS = [
  { value: "current", label: "현재", title: "회색 면으로 고른 줄을 나타냅니다" },
  { value: "invert", label: "반전", title: "고른 줄만 흑백이 뒤집힙니다" },
  { value: "magnify", label: "돋보기", title: "고른 줄의 글자가 커집니다" },
] as const satisfies readonly { value: ContextMenuLook; label: string; title: string }[];

export const parseContextMenuLook = (raw: unknown): ContextMenuLook =>
  CONTEXT_MENU_LOOKS.find((look) => look.value === raw)?.value ?? DEFAULT_CONTEXT_MENU_LOOK;

function readContextMenuLook(): ContextMenuLook {
  try {
    return parseContextMenuLook(globalThis.localStorage?.getItem(CONTEXT_MENU_LOOK_KEY));
  } catch {
    return DEFAULT_CONTEXT_MENU_LOOK;
  }
}

let chosen: ContextMenuLook | null = null;
const listeners = new Set<() => void>();

const chosenLook = (): ContextMenuLook => (chosen ??= readContextMenuLook());

function applyLook(look: ContextMenuLook): void {
  chosen = look;
  listeners.forEach((listener) => listener());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === CONTEXT_MENU_LOOK_KEY) applyLook(parseContextMenuLook(event.newValue));
  });
}

export function chooseContextMenuLook(look: ContextMenuLook): void {
  applyLook(look);
  try {
    globalThis.localStorage?.setItem(CONTEXT_MENU_LOOK_KEY, look);
  } catch {
    return;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useChosenContextMenuLook = (): ContextMenuLook => useSyncExternalStore(subscribe, chosenLook, () => DEFAULT_CONTEXT_MENU_LOOK);
