// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { ConfirmDialog } from "./ConfirmDialog";

resetDomAfterEach();

beforeEach(() => installDomShims());

const open = (props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog title="키를 지웁니다" confirmLabel="키 지우기" tone="danger" onConfirm={onConfirm} onCancel={onCancel} {...props}>
      <p>되돌릴 수 없습니다.</p>
    </ConfirmDialog>,
  );
  return { onConfirm, onCancel };
};

test("제목을 이름으로 갖는 alertdialog이고 처음 초점은 취소에 있다", () => {
  open();
  expect(screen.getByRole("alertdialog", { name: "키를 지웁니다" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "취소" }));
});

test("위험 확인은 danger 단추, 일반 확인은 primary 단추다", () => {
  open();
  expect(screen.getByRole("button", { name: "키 지우기" }).className).toContain("btn-danger");
});

test("일반 확인은 primary 단추를 쓴다", () => {
  open({ tone: "primary", confirmLabel: "확인" });
  expect(screen.getByRole("button", { name: "확인" }).className).toContain("btn-primary");
});

test("확인과 취소 단추가 각각 알맞은 함수를 부르고 Esc는 취소다", () => {
  const { onConfirm, onCancel } = open();
  fireEvent.click(screen.getByRole("button", { name: "키 지우기" }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test("처리 중에는 두 단추가 잠기고 Esc로도 닫히지 않는다", () => {
  const { onCancel } = open({ busy: true });
  expect((screen.getByRole("button", { name: "취소" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "키 지우기" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  expect(onCancel).not.toHaveBeenCalled();
});

test("확인 조건이 모자라면 확인만 잠그고 오류는 알림으로 보인다", () => {
  open({ confirmDisabled: true, error: "서버에 닿지 않았습니다" });
  expect((screen.getByRole("button", { name: "키 지우기" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "취소" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("서버에 닿지 않았습니다");
});
