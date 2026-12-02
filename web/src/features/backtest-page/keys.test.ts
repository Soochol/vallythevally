import { expect, test } from "vitest";
import { keyAction, type KeyPress } from "./keys";

const press = (key: string, code: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test("Ctrl·Cmd 조합은 편집기에서 치는 중에도 실행·저장·말로 쓰기·모드·서식·A로 고정이 된다", () => {
  expect(keyAction(press("Enter", "Enter", { ctrlKey: true }), true)).toEqual({ kind: "run" });
  expect(keyAction(press("k", "KeyK", { metaKey: true }), true)).toEqual({ kind: "speak" });
  expect(keyAction(press("\\", "Backslash", { ctrlKey: true }), true)).toEqual({ kind: "mode" });
  expect(keyAction(press("F", "KeyF", { ctrlKey: true, shiftKey: true }), true)).toEqual({ kind: "format" });
  expect(keyAction(press("A", "KeyA", { ctrlKey: true, shiftKey: true }), true)).toEqual({ kind: "pin" });
  expect(keyAction(press("\\", "Backslash", { ctrlKey: true, altKey: true }), true)).toBeNull();
  expect(keyAction(press("s", "KeyS", { ctrlKey: true }), true)).toEqual({ kind: "save" });
  expect(keyAction(press("ㄴ", "KeyS", { metaKey: true }), false)).toEqual({ kind: "save" });
  expect(keyAction(press("x", "KeyX", { ctrlKey: true }), false)).toBeNull();
});

test("Alt+1~5는 결과 탭을 고르고, 맥의 Option 글자도 키 자리로 읽는다", () => {
  expect(keyAction(press("1", "Digit1", { altKey: true }), true)).toEqual({ kind: "tab", index: 0 });
  expect(keyAction(press("∞", "Digit5", { altKey: true }), false)).toEqual({ kind: "tab", index: 4 });
  expect(keyAction(press("6", "Digit6", { altKey: true }), false)).toBeNull();
});

test("?와 J·K는 글자를 치는 중이 아닐 때만 단축키 판과 거래 옮기기가 된다", () => {
  expect(keyAction(press("?", "Slash", { shiftKey: true }), false)).toEqual({ kind: "keys" });
  expect(keyAction(press("?", "Slash", { shiftKey: true }), true)).toBeNull();
  expect(keyAction(press("j", "KeyJ"), false)).toEqual({ kind: "trade", by: 1 });
  expect(keyAction(press("k", "KeyK"), false)).toEqual({ kind: "trade", by: -1 });
  expect(keyAction(press("j", "KeyJ"), true)).toBeNull();
  expect(keyAction(press("J", "KeyJ", { shiftKey: true }), false)).toBeNull();
});
