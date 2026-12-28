// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore, visibleToasts } from "../../stores/selection";
import { closeLoginPrompt, useLoginPromptStore } from "../../stores/visitorGate";
import { setIndicatorCodeOpener } from "./indicatorCodeLink";
import { LOGIN_FOR_CODE, useConditionCode } from "./useConditionCode";

const WINDOW = "screener" as WindowId;
const open = vi.fn();
const create = () => renderHook(() => useConditionCode(WINDOW, "a")).result.current!.create();
const initialPhase = usePersistStore.getState().phase;

beforeEach(() => {
  open.mockClear();
  setIndicatorCodeOpener(open);
  usePersistStore.setState({ phase: initialPhase });
  closeLoginPrompt();
  useSelectionStore.getState().clearToasts();
});

it("코드로 새로 만들면 새 조건 줄과 이은 빈 코드를 연다", () => {
  create();
  expect(open).toHaveBeenCalledWith({ indicatorId: null, window: WINDOW, reveal: undefined, link: { window: WINDOW, screen: "a", indicatorId: expect.any(String), line: null, created: true } });
});

it("로그인하지 않은 방문자에게는 열지 않고 로그인이 필요하다고 알린다", () => {
  usePersistStore.setState({ phase: { kind: "visitor" } as never });
  create();
  expect(open).not.toHaveBeenCalled();
  expect(useLoginPromptStore.getState().open).toBe(true);
  expect(visibleToasts(useSelectionStore.getState()).map((toast) => toast.text)).toContain(LOGIN_FOR_CODE);
});
