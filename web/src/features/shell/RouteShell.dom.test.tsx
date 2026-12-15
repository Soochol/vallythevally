// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, fireEvent, getConfig, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { useAccountStore } from "../../stores/account";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useIpDialog } from "../direct-feed/ipDialog";
import { LandingBar } from "../landing/LandingBar";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { RouteShell } from "./RouteShell";

const direct = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../feed/direct/config", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../feed/direct/config")>()), readDirectEnabled: () => direct.enabled }));
const settingsGate = vi.hoisted(() => ({ wait: null as null | Promise<void> }));
vi.mock("../system-settings/SystemSettingsDialog", async (importOriginal) => {
  if (settingsGate.wait) await settingsGate.wait;
  return await importOriginal<typeof import("../system-settings/SystemSettingsDialog")>();
});

const NO_KEY_LINK: KiwoomLinkStatus = {
  environment: "real",
  keySource: "none",
  appKeyTail: null,
  credentialId: null,
  state: "noKey",
  problem: null,
  message: "연결 안 됨",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: null,
  symbolCount: null,
  registeredIp: null,
  atStart: null,
};

function stubWizardEndpoints() {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/system/kiwoom") return { body: NO_KEY_LINK };
    if (pathname === "/api/system/orders") return { body: { accounts: [], activeKeyId: null } };
    if (pathname === "/api/system/settings") return { body: { kiwoomTarget: { kind: "kiwoom", host: "api.kiwoom.com" } } };
    return { status: 404, body: {} };
  });
}

const LOCAL_ONLY: AccountStatus = { state: "local_only" };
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

beforeEach(() => {
  installDomShims();
  useAccountStore.setState({ status: null, loginFailure: null });
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null, pushes: 0, sourcePushes: 0, sourceRevision: 0 });
  usePersistStore.setState({ phase: { kind: "restoring" } });
  useSelectionStore.setState({ dialog: null, toast: null });
  useWizardStore.setState({ open: false });
  useIpDialog.getState().hide();
});

resetDomAfterEach();

test("시스템 설정 청크가 IP 창보다 늦게 열려도 IP 창이 설정 창 위에 겹치고 포커스를 지킨다", async () => {
  stubWizardEndpoints();
  let releaseSettings!: () => void;
  settingsGate.wait = new Promise<void>((resolve) => {
    releaseSettings = resolve;
  });
  const shown: string[] = [];
  const baseShowPopover = HTMLElement.prototype.showPopover;
  HTMLElement.prototype.showPopover = function () {
    baseShowPopover.call(this);
    shown.push(this.querySelector("h2")?.textContent ?? "");
  };
  try {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <RouteShell>
            <div>본문</div>
          </RouteShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      useIpDialog.getState().show();
      useSelectionStore.getState().openSystemSettings("kiwoom");
    });
    expect(screen.queryByRole("dialog", { name: "시스템 설정" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "이 PC IP 확인" })).toBeNull();

    settingsGate.wait = null;
    await act(async () => {
      releaseSettings();
    });

    const settingsDialog = await screen.findByRole("dialog", { name: "시스템 설정" });
    const ipDialog = await screen.findByRole("dialog", { name: "이 PC IP 확인" });
    expect(settingsDialog.parentElement!.hasAttribute("data-nested")).toBe(false);
    expect(ipDialog.parentElement!.hasAttribute("data-nested")).toBe(true);
    expect(shown).toEqual(["시스템 설정", "이 PC IP 확인"]);
    expect(settingsDialog.contains(document.activeElement)).toBe(false);
    expect(ipDialog.contains(document.activeElement)).toBe(true);

    fireEvent.click(within(ipDialog).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("dialog", { name: "이 PC IP 확인" })).toBeNull();
    expect(settingsDialog.contains(document.activeElement)).toBe(true);
    queryClient.clear();
  } finally {
    settingsGate.wait = null;
    HTMLElement.prototype.showPopover = baseShowPopover;
  }
});

test("F12: 복원 중(restoring)에는 LandingBar 계정 메뉴 단추가 비활성이고 RouteShell이 시스템 설정 창을 열지 않는다", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSelectionStore.setState({ dialog: { kind: "system-settings", menu: null } });
  const ref = createRef<HTMLButtonElement>();
  const wrap = (overlaysEnabled: boolean, restoring: boolean) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RouteShell overlaysEnabled={overlaysEnabled}>
          <LandingBar signedOut={false} restoring={restoring} loginOpen={false} loginRef={ref} onToggleLogin={() => {}} />
        </RouteShell>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(wrap(false, true));

  const button = screen.getByTestId("account-menu-button") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByRole("menu", { name: "계정 메뉴" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "시스템 설정" })).toBeNull();

  usePersistStore.setState({ phase: { kind: "ready" } });
  useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
  rerender(wrap(true, false));

  expect((screen.getByTestId("account-menu-button") as HTMLButtonElement).disabled).toBe(false);
  expect(await screen.findByRole("dialog", { name: "시스템 설정" })).toBeTruthy();
});

test("signedOutRedirect 경로는 signed_out에서 홈으로 이동하고 처음 설정 마법사를 숨긴다", async () => {
  stubWizardEndpoints();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAccountStore.setState({ status: LOCAL_ONLY, loginFailure: null });
  useWizardStore.setState({ open: true });

  const renderCollector = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/collector"]}>
        <Routes>
          <Route
            path="/collector"
            element={
              <RouteShell signedOutRedirect overlaysEnabled={false}>
                <div>수집 현황판</div>
              </RouteShell>
            }
          />
          <Route path="/" element={<div data-testid="home-route" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );

  const { rerender } = render(renderCollector());
  expect(await screen.findByRole("dialog", { name: "처음 설정" })).toBeTruthy();

  useAccountStore.setState({ status: { state: "signed_out" }, loginFailure: null });
  rerender(renderCollector());
  expect(screen.getByTestId("home-route")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "처음 설정" })).toBeNull();
  queryClient.clear();
});

test("F57 키 주인 대화상자는 홈·수집 현황판과 처음 설정 마법사 위에는 뜨지 않고 작업 화면에서 뜬다", async () => {
  stubWizardEndpoints();
  direct.enabled = true;
  sessionStorage.clear();
  const key = "A".repeat(43);
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([{ id: key, broker: "kiwoom", alias: "주계좌" }]);
  useKeyPresenceStore.getState().setOwner(key, "elsewhere");
  useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (accountDialogs: boolean | undefined) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RouteShell accountDialogs={accountDialogs}>
          <div>본문</div>
        </RouteShell>
      </MemoryRouter>
    </QueryClientProvider>
  );

  const { rerender } = render(wrap(undefined));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();

  act(() => useWizardStore.setState({ open: true }));
  rerender(wrap(true));
  expect(await screen.findByRole("dialog", { name: "처음 설정" })).toBeTruthy();
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();

  act(() => useWizardStore.setState({ open: false }));
  expect(screen.getByTestId("key-owner-dialog")).toBeTruthy();

  direct.enabled = false;
  useKeyPresenceStore.getState().setEngine("off");
  queryClient.clear();
});

test("IP 창은 설정 창 없이도 뜨고, 설정 창과 함께 열면 그 위에 겹치며, 닫으면 다시 저절로 뜨지 않는다", async () => {
  stubWizardEndpoints();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAccountStore.setState({ status: { state: "local_only" }, loginFailure: null });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RouteShell>
          <div>본문</div>
        </RouteShell>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const ipDialog = () => screen.queryByRole("dialog", { name: "이 PC IP 확인" });

  act(() => useIpDialog.getState().show());
  await screen.findByRole("dialog", { name: "이 PC IP 확인" });
  expect(screen.queryByRole("dialog", { name: "시스템 설정" })).toBeNull();
  act(() => useIpDialog.getState().hide());

  act(() => {
    useIpDialog.getState().show();
    useSelectionStore.getState().openSystemSettings("kiwoom");
  });
  const settingsDialog = await screen.findByRole("dialog", { name: "시스템 설정" });
  const nestedIpDialog = await screen.findByRole("dialog", { name: "이 PC IP 확인" });
  expect(nestedIpDialog.parentElement!.hasAttribute("data-nested")).toBe(true);
  expect(settingsDialog.contains(document.activeElement)).toBe(false);
  expect(nestedIpDialog.contains(document.activeElement)).toBe(true);
  fireEvent.click(within(nestedIpDialog).getByRole("button", { name: "닫기" }));
  expect(ipDialog()).toBeNull();
  expect(settingsDialog.contains(document.activeElement)).toBe(true);
  act(() => useSelectionStore.getState().closeDialog());
  act(() => useSelectionStore.getState().openSystemSettings("kiwoom"));
  expect(ipDialog()).toBeNull();
  queryClient.clear();
});
