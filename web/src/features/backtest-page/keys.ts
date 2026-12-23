import { hasBlockingLayer } from "../../ui/topLayer";

export type KeyAction = { kind: "run" | "speak" | "code" | "format" | "pin" | "save" | "keys" } | { kind: "trade"; by: 1 | -1 };

export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export const BACKTEST_KEYS: ReadonlyArray<{ keys: string[]; name: string }> = [
  { keys: ["Ctrl+Enter"], name: "지금 바로 계산" },
  { keys: ["Ctrl+K"], name: "말로 쓰기 칸으로" },
  { keys: ["Ctrl+\\"], name: "코드 고치기 열고 접기" },
  { keys: ["Ctrl+Shift+F"], name: "서식 맞추기" },
  { keys: ["Ctrl+Shift+A"], name: "지금 곡선 남겨 두기" },
  { keys: ["J", "K"], name: "다음·이전 매매" },
  { keys: ["Ctrl+S"], name: "전략 저장" },
  { keys: ["?"], name: "이 단축키 판" },
];

export function keyAction(press: KeyPress, typing: boolean): KeyAction | null {
  const command = press.ctrlKey || press.metaKey;
  if (command && !press.altKey) {
    if (press.key === "Enter" && !press.shiftKey) return { kind: "run" };
    if (press.code === "KeyS" && !press.shiftKey) return { kind: "save" };
    if (press.key === "\\" && !press.shiftKey) return { kind: "code" };
    if (press.code === "KeyK" && !press.shiftKey) return { kind: "speak" };
    if (press.code === "KeyF" && press.shiftKey) return { kind: "format" };
    if (press.code === "KeyA" && press.shiftKey) return { kind: "pin" };
    return null;
  }
  if (typing || command || press.altKey) return null;
  if (press.key === "?") return { kind: "keys" };
  if (press.shiftKey) return null;
  if (press.code === "KeyJ") return { kind: "trade", by: 1 };
  if (press.code === "KeyK") return { kind: "trade", by: -1 };
  return null;
}

export function keysBlocked(event: KeyboardEvent): boolean {
  return event.defaultPrevented || event.isComposing || hasBlockingLayer() || document.querySelector("[role=dialog], [role=alertdialog]") !== null;
}
