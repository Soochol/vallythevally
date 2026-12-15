// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, getConfig, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

type SettingsChunk = "never" | "fails";

const LAZY_DIALOG_WAIT_MS = 10_000;
const LAZY_DIALOG_TEST_TIMEOUT_MS = 25_000;
vi.setConfig({ testTimeout: LAZY_DIALOG_TEST_TIMEOUT_MS });
const defaultAsyncUtilTimeout = getConfig().asyncUtilTimeout;

beforeAll(() => {
  configure({ asyncUtilTimeout: LAZY_DIALOG_WAIT_MS });
});

afterAll(() => {
  configure({ asyncUtilTimeout: defaultAsyncUtilTimeout });
});

async function renderShell(outcome: SettingsChunk) {
  vi.resetModules();
  vi.doMock("../system-settings/SystemSettingsDialog", () => (outcome === "fails" ? Promise.reject(new Error("설정 청크를 받지 못함")) : new Promise<never>(() => {})));
  const [{ RouteShell }, { ShellErrorBoundary, SHELL_ERROR_TITLE }, { useAccountStore }, { useSelectionStore }, { useIpDialog }] = await Promise.all([
    import("./RouteShell"),
    import("./ShellErrorBoundary"),
    import("../../stores/account"),
    import("../../stores/selection"),
    import("../direct-feed/ipDialog"),
  ]);
  useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ShellErrorBoundary>
          <RouteShell>
            <div>본문</div>
          </RouteShell>
        </ShellErrorBoundary>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { useSelectionStore, useIpDialog, SHELL_ERROR_TITLE };
}

beforeEach(() => {
  installDomShims();
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: { environment: "real", keySource: "none", appKeyTail: null, credentialId: null, state: "noKey", problem: null, message: "연결 안 됨", retryAt: null, needsAcknowledgement: false, step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: null } };
    return { status: 404, body: {} };
  });
});

resetDomAfterEach();

test("설정 창을 함께 열지 않으면 IP 창은 설정 청크를 기다리지 않고 열린다", async () => {
  const shell = await renderShell("never");
  await act(async () => {
    shell.useIpDialog.getState().show();
  });
  expect(await screen.findByRole("dialog", { name: "이 PC IP 확인" })).toBeTruthy();
});

test("설정 청크가 끝나지 않는 동안 설정 창을 닫으면 기다리던 IP 창이 열린다", async () => {
  const shell = await renderShell("never");
  await act(async () => {
    shell.useIpDialog.getState().show();
    shell.useSelectionStore.getState().openSystemSettings("kiwoom");
  });
  expect(screen.queryByRole("dialog", { name: "이 PC IP 확인" })).toBeNull();
  await act(async () => {
    shell.useSelectionStore.getState().closeDialog();
  });
  expect(await screen.findByRole("dialog", { name: "이 PC IP 확인" })).toBeTruthy();
});

test("설정 청크를 받지 못하면 IP 창을 숨긴 채 기다리지 않고 셸 오류 화면에서 다시 불러오게 한다", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const shell = await renderShell("fails");
    await act(async () => {
      shell.useIpDialog.getState().show();
      shell.useSelectionStore.getState().openSystemSettings("kiwoom");
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(shell.SHELL_ERROR_TITLE));
    expect(screen.getByRole("button", { name: "다시 불러오기" })).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});
