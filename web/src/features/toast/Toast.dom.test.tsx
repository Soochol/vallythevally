// @vitest-environment happy-dom
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { Toast } from "./Toast";

installDomShims();
resetDomAfterEach();
afterEach(() => useSelectionStore.getState().clearToasts());

test("알림의 되돌리기가 쓴 Ctrl+Z는 뒤에 등록한 창 단축키로 넘어가지 않는다", () => {
  render(<Toast />);
  const laterShortcut = vi.fn();
  window.addEventListener("keydown", laterShortcut, true);
  const undo = vi.fn();
  act(() => useSelectionStore.getState().showToast("드로잉을 지웠습니다", { available: () => true, run: undo }));

  fireEvent.keyDown(document.body, { code: "KeyZ", ctrlKey: true });
  expect(undo).toHaveBeenCalledTimes(1);
  expect(laterShortcut).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { code: "KeyZ", ctrlKey: true });
  expect(laterShortcut).toHaveBeenCalledTimes(1);
  window.removeEventListener("keydown", laterShortcut, true);
});
