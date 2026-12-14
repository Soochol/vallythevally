// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { takeDefaultOpenRequest } from "../../persist/defaultOpen";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const persistMocks = vi.hoisted(() => ({
  suspendSetup: vi.fn(),
}));

vi.mock("../../persist/boot", () => ({
  suspendSetup: persistMocks.suspendSetup,
}));

import { SHELL_ERROR_TITLE, ShellErrorBoundary, ShellErrorScreen } from "./ShellErrorBoundary";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  sessionStorage.clear();
  persistMocks.suspendSetup.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function CrashOnRender(): never {
  throw new Error("render boom");
}

test("ShellErrorBoundary는 렌더 예외를 잡으면 즉시 suspendSetup을 호출한다", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(
    <ShellErrorBoundary>
      <CrashOnRender />
    </ShellErrorBoundary>,
  );

  expect(screen.getByRole("alert").textContent).toContain(SHELL_ERROR_TITLE);
  expect(persistMocks.suspendSetup).toHaveBeenCalledOnce();
});

test("기본 화면으로 열기는 suspendSetup 뒤 기본 화면 요청을 남기고 새로고침한다", () => {
  const reload = vi.fn();
  render(<ShellErrorScreen error={new Error("boom")} reload={reload} />);

  fireEvent.click(screen.getByRole("button", { name: "기본 화면으로 열기" }));

  expect(persistMocks.suspendSetup).toHaveBeenCalledOnce();
  expect(takeDefaultOpenRequest()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});
