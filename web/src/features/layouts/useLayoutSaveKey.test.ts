import { expect, test } from "vitest";
import { isLayoutSaveKey, type LayoutSaveKeyEvent, type LayoutSaveKeyScene, matchesLayoutSaveKey } from "./useLayoutSaveKey";

const baseEvent = (overrides: Partial<LayoutSaveKeyEvent> = {}): LayoutSaveKeyEvent => ({
  code: "KeyS",
  key: "s",
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  isComposing: false,
  ...overrides,
});

const readyScene = (overrides: Partial<LayoutSaveKeyScene> = {}): LayoutSaveKeyScene => ({
  desktop: true,
  ready: true,
  wizardShown: false,
  dialogOpen: false,
  blockingLayer: false,
  confirming: false,
  naming: false,
  typing: false,
  ...overrides,
});

test("matchesLayoutSaveKey는 Ctrl+S와 Cmd+S만 받는다", () => {
  expect(matchesLayoutSaveKey(baseEvent())).toBe(true);
  expect(matchesLayoutSaveKey(baseEvent({ ctrlKey: false, metaKey: true }))).toBe(true);
  expect(matchesLayoutSaveKey(baseEvent({ key: "ㄴ", code: "KeyS" }))).toBe(true);
  expect(matchesLayoutSaveKey(baseEvent({ key: "S", code: "" }))).toBe(true);
  expect(matchesLayoutSaveKey(baseEvent({ ctrlKey: false, metaKey: false }))).toBe(false);
  expect(matchesLayoutSaveKey(baseEvent({ altKey: true }))).toBe(false);
  expect(matchesLayoutSaveKey(baseEvent({ shiftKey: true }))).toBe(false);
  expect(matchesLayoutSaveKey(baseEvent({ code: "KeyK", key: "k" }))).toBe(false);
  expect(matchesLayoutSaveKey(baseEvent({ defaultPrevented: true }))).toBe(false);
  expect(matchesLayoutSaveKey(baseEvent({ isComposing: true }))).toBe(false);
});

test("isLayoutSaveKey는 모달·차단 레이어·입력·이름 편집·확인 창이 없을 때만 저장을 허용한다", () => {
  expect(isLayoutSaveKey(baseEvent(), readyScene())).toBe(true);
  expect(isLayoutSaveKey(baseEvent({ defaultPrevented: true }), readyScene())).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ blockingLayer: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ dialogOpen: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ wizardShown: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ typing: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ naming: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ confirming: true }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ desktop: false }))).toBe(false);
  expect(isLayoutSaveKey(baseEvent(), readyScene({ ready: false }))).toBe(false);
});
