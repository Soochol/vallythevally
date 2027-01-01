// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { takeDefaultOpenRequest } from "../../persist/defaultOpen";
import { installAppApiSession } from "../../session/apiSession";
import { useAccountStore } from "../../stores/account";
import { useNewBuildStore } from "../../stores/newBuild";
import { errorResponse, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const persistMocks = vi.hoisted(() => ({
  suspendSetup: vi.fn(),
}));

vi.mock("../../persist/boot", () => ({
  suspendSetup: persistMocks.suspendSetup,
}));

import { OLD_BUILD_TITLE, SHELL_ERROR_TITLE, ShellErrorBoundary, ShellErrorScreen } from "./ShellErrorBoundary";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  sessionStorage.clear();
  useNewBuildStore.setState({ version: null });
  persistMocks.suspendSetup.mockClear();
  stubFetch(() => new Response(null, { status: 404 }));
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

describe("오류 보내기", () => {
  const toggle = () => fireEvent.click(screen.getByRole("button", { name: "오류 보내기" }));
  const description = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "설명" });
  const submit = () => fireEvent.submit(screen.getByRole("form", { name: "오류 보내기" }));

  beforeEach(() => {
    installAppApiSession(async () => true);
    useServerModeStore.setState({ kind: "public" });
    useAccountStore.setState({ status: { state: "signed_in", provider: "google", accountId: "acct-1" } as never });
  });

  test("접었다 펴도 쓴 설명이 남고 보내는 중이면 다시 보내지 않는다", async () => {
    const { calls } = stubFetch(() => new Promise<Response>(() => {}));
    render(<ShellErrorScreen error={new Error("boom")} />);
    toggle();
    fireEvent.change(description(), { target: { value: "길게 쓴 설명" } });
    toggle();
    expect(screen.queryByRole("form")).toBeNull();
    toggle();
    expect(description().value).toBe("길게 쓴 설명");

    submit();
    toggle();
    toggle();
    submit();
    await act(async () => {});
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  test("서버가 새 버전이면 오류 신고 대신 새로 고침을 권한다", async () => {
    stubFetch(() => Response.json({ version: "9999.1.1" }));
    const reload = vi.fn();
    render(<ShellErrorScreen error={new Error("boom")} reload={reload} />);

    expect(await screen.findByRole("heading", { name: OLD_BUILD_TITLE })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "오류 보내기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "새로 고침" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  test("신고를 쓰는 중에 새 버전을 알게 되어도 쓴 설명이 남는다", () => {
    render(<ShellErrorScreen error={new Error("boom")} />);
    toggle();
    fireEvent.change(description(), { target: { value: "길게 쓴 설명" } });
    act(() => useNewBuildStore.setState({ version: "9999.1.1" }));

    expect(description().value).toBe("길게 쓴 설명");
  });

  test("로그인이 끝나 보내지 못해도 이유와 쓴 설명이 남는다", async () => {
    stubFetch(() => errorResponse("로그인이 필요합니다", { code: "signed_out", status: 401 }));
    render(<ShellErrorScreen error={new Error("boom")} />);
    toggle();
    fireEvent.change(description(), { target: { value: "길게 쓴 설명" } });
    submit();

    await vi.waitFor(() => expect(useAccountStore.getState().status?.state).toBe("signed_out"));
    expect((await screen.findByRole("status")).textContent).toBe("보내지 못했습니다. 로그인이 필요합니다");
    expect(description().value).toBe("길게 쓴 설명");
  });
});
