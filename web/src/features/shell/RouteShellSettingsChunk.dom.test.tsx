// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, getConfig, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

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

async function renderShell() {
  vi.resetModules();
  vi.doMock("../system-settings/SystemSettingsDialog", () => Promise.reject(new Error("설정 청크를 받지 못함")));
  const [{ RouteShell }, { ShellErrorBoundary, SHELL_ERROR_TITLE }, { useAccountStore }, { useSelectionStore }] = await Promise.all([
    import("./RouteShell"),
    import("./ShellErrorBoundary"),
    import("../../stores/account"),
    import("../../stores/selection"),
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
  return { useSelectionStore, SHELL_ERROR_TITLE };
}

beforeEach(() => {
  installDomShims();
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: { environment: "real", keySource: "none", appKeyTail: null, credentialId: null, state: "noKey", problem: null, message: "연결 안 됨", retryAt: null, needsAcknowledgement: false, step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: null } };
    return { status: 404, body: {} };
  });
});

resetDomAfterEach();

test("설정 청크를 받지 못하면 상세도 기다리지 않고 셸 오류 화면에서 다시 불러오게 한다", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const shell = await renderShell();
    await act(async () => {
      shell.useSelectionStore.getState().openSystemSettings({ at: "detail", detail: { kind: "vault-sync" } });
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(shell.SHELL_ERROR_TITLE));
    expect(screen.getByRole("button", { name: "다시 불러오기" })).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});
