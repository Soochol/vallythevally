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
import { quoteBook } from "../../stores/realtime";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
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
  quoteBook.clear();
});

resetDomAfterEach();

test("시스템 설정 청크가 늦게 와도 상세는 설정 창 하나 안에 열리고 초점은 제목에 둔다", async () => {
  stubWizardEndpoints();
  let releaseSettings!: () => void;
  settingsGate.wait = new Promise<void>((resolve) => {
    releaseSettings = resolve;
  });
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
      useSelectionStore.getState().openSystemSettings({ at: "detail", detail: { kind: "vault-sync" } });
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    settingsGate.wait = null;
    await act(async () => {
      releaseSettings();
    });

    const settingsDialog = await screen.findByRole("dialog", { name: "시스템 설정" });
    const title = await within(settingsDialog).findByRole("heading", { name: "다른 기기에서도 쓰기" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(settingsDialog.parentElement!.hasAttribute("data-nested")).toBe(false);
    expect(document.activeElement).toBe(title);
    queryClient.clear();
  } finally {
    settingsGate.wait = null;
  }
});

test("F12: 복원 중(restoring)에는 LandingBar 계정 메뉴 단추가 비활성이고 RouteShell이 시스템 설정 창을 열지 않는다", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSelectionStore.setState({ dialog: { kind: "system-settings", place: { at: "home" } } });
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

test("signedOutRedirect 경로는 데스크톱 signed_out에서 /home으로 이동하고 처음 설정 마법사를 숨긴다", async () => {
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
          <Route path="/home" element={<div data-testid="signed-out-home-route" />} />
          <Route path="/" element={<div data-testid="root-route" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );

  const { rerender } = render(renderCollector());
  expect(await screen.findByRole("dialog", { name: "처음 설정" })).toBeTruthy();

  useAccountStore.setState({ status: { state: "signed_out" }, loginFailure: null });
  rerender(renderCollector());
  expect(screen.getByTestId("signed-out-home-route")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "처음 설정" })).toBeNull();
  queryClient.clear();
});

test("모바일 signedOutRedirect 경로는 /로 이동하고 일반 경로는 랜딩을 보여준다", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAccountStore.setState({ status: { state: "signed_out" }, loginFailure: null });

  render(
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
          <Route
            path="/"
            element={
              <RouteShell>
                <div>작업 영역</div>
              </RouteShell>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByTestId("landing")).toBeTruthy();
  queryClient.clear();
});

test("데스크톱 signed_out은 /에서 /home으로 이동해 로그인 단추와 홈 셸을 보여준다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/quotes") return { status: 200, body: [] };
    return { status: 404, body: {} };
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAccountStore.setState({ status: { state: "signed_out" }, loginFailure: null });

  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route
            path="/"
            element={
              <RouteShell>
                <div>작업 영역</div>
              </RouteShell>
            }
          />
          <Route
            path="/home"
            element={
              <RouteShell>
                <div>로그인 홈</div>
              </RouteShell>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  try {
    const loginButton = await screen.findByRole("button", { name: "로그인" });
    expect(loginButton).toBeTruthy();
    expect(screen.queryByTestId("landing")).toBeNull();
  } finally {
    unmount();
    quoteBook.clear();
    queryClient.clear();
  }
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

test("상세를 닫으면 다시 저절로 뜨지 않는다", async () => {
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

  act(() => useSelectionStore.getState().openSystemSettings({ at: "detail", detail: { kind: "vault-sync" } }));
  const settingsDialog = await screen.findByRole("dialog", { name: "시스템 설정" });
  expect(within(settingsDialog).getByRole("heading", { name: "다른 기기에서도 쓰기" })).toBeTruthy();
  fireEvent.click(within(settingsDialog).getAllByRole("button", { name: "닫기" }).at(-1)!);
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => useSelectionStore.getState().openSystemSettings({ at: "menu", menu: "kiwoom" }));
  const reopened = await screen.findByRole("dialog", { name: "시스템 설정" });
  expect(within(reopened).queryByRole("heading", { name: "다른 기기에서도 쓰기" })).toBeNull();
  queryClient.clear();
});
