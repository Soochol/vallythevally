// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderElement, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import type { MyLevelSummary } from "../../api/community";
import { useServerModeStore } from "../../api/serverMode";
import { useSessionCapabilitiesStore, useSessionProfileStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useUiStore } from "../../stores/ui";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { useSelectionStore } from "../../stores/selection";
import { AccountMenuButton } from "./AccountMenuButton";
import { LogoutConfirm } from "./LogoutConfirm";
import "./MePopover";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const render = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderElement(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          {children}
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
};

beforeEach(() => {
  installDomShims();
  useAlertCenterStore.getState().close();
  useSelectionStore.setState({ dialog: null });
  useServerModeStore.setState({ kind: "public" });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: null });
  useSessionProfileStore.setState({ nickname: null, chosenNickname: null, email: null });
  useAccountStore.setState({ status: SIGNED_IN });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKeyPresenceStore.getState().setVault({ type: "keys", count: 0 });
  useKeyPresenceStore.getState().setEngine("off");
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

const popover = () => screen.queryByRole("dialog", { name: "알림과 계정" });
const trigger = () => screen.getByTestId("account-menu-button");

const openPopover = async () => {
  render(<AccountMenuButton />);
  fireEvent.click(trigger());
  await screen.findByRole("dialog", { name: "알림과 계정" });
};

test("단추는 aria-expanded로 열림을 알리고 Esc는 단추로 초점을 돌린다", async () => {
  await openPopover();
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(popover()).toBeNull();
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger());
});

test("로그아웃은 한 단계 확인을 거치고 취소하면 로그아웃 단추로 초점이 돌아온다", async () => {
  await openPopover();
  fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));
  const confirm = screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  expect(confirm.textContent).toContain("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  expect(confirm.textContent).not.toMatch(/게이트웨이|키움|한투|점검/);
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "로그아웃" }));
});

test("로그아웃 확인에서 Esc는 확인만 취소하고 팝오버는 남긴다", async () => {
  await openPopover();
  fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(popover()).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(popover()).toBeNull();
});

test("정한 닉네임이 바뀌면 아바타 이니셜과 이름이 갱신된다", async () => {
  await openPopover();
  expect(trigger().getAttribute("aria-label")).toBe("네이버 계정 알림과 계정");
  act(() => {
    useSessionProfileStore.setState({ chosenNickname: "수진" });
  });
  expect(trigger().querySelector(".acct-avatar-text")?.textContent).toBe("수");
  expect(trigger().getAttribute("aria-label")).toBe("수진 알림과 계정");
  expect(popover()?.textContent).toContain("수진");
});

test.each([{ state: "local_only" } as const, null])("계정이 없거나 상태를 모르면 로그아웃과 프로필 단추가 없다", async (status) => {
  useAccountStore.setState({ status });
  await openPopover();
  expect(trigger().getAttribute("aria-label")).toBe("알림과 설정");
  expect(screen.queryByRole("button", { name: "로그아웃" })).toBeNull();
  expect(screen.queryByTitle("계정 설정 열기")).toBeNull();
  expect(screen.getByRole("button", { name: "시스템 설정" })).toBeTruthy();
});

test("설정 단추는 팝오버를 닫고 시스템 설정을 열며 단축키는 실제 바인딩에서 나온다", async () => {
  await openPopover();
  const settings = screen.getByRole("button", { name: "시스템 설정" });
  expect(settings.title).toBe("시스템 설정 (Alt+,)");
  fireEvent.click(settings);
  expect(popover()).toBeNull();
  expect(useSelectionStore.getState().dialog).toMatchObject({ kind: "system-settings" });
});

test("프로필을 누르면 계정 탭이 열린다", async () => {
  await openPopover();
  fireEvent.click(screen.getByTitle("계정 설정 열기"));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "account" } });
});

test("F21: 열린 상태에서 disabled가 true였다가 다시 false가 돼도 저절로 다시 열리지 않는다", async () => {
  const view = render(<AccountMenuButton disabled={false} />);
  fireEvent.click(trigger());
  await screen.findByRole("dialog", { name: "알림과 계정" });
  view.rerender(<AccountMenuButton disabled={true} />);
  expect(popover()).toBeNull();
  view.rerender(<AccountMenuButton disabled={false} />);
  expect(popover()).toBeNull();
});

test("F7: 열린 상태에서 로그아웃을 거쳐 재로그인해도 저절로 다시 열리지 않는다", async () => {
  await openPopover();
  act(() => {
    useAccountStore.setState({ status: { state: "signed_out" } });
  });
  expect(screen.queryByTestId("account-menu-button")).toBeNull();
  act(() => {
    useAccountStore.setState({ status: SIGNED_IN });
  });
  expect(popover()).toBeNull();
});

const KEY_ID = "A".repeat(43);

const seedDirectKey = () => {
  const store = useKeyPresenceStore.getState();
  store.setVault({ type: "keys", count: 1 });
  store.setEngine("ready");
  store.receiveKeys([{ id: KEY_ID, broker: "kiwoom", alias: "주계좌" }]);
  store.receiveEvent({ type: "key", key: KEY_ID, view: { type: "ready" } });
  store.receiveEvent({ type: "key_account", key: KEY_ID, account: "5000000100" });
  store.setOwner(KEY_ID, "owned");
};

test("LogoutConfirm: 키가 있으면 키 삭제 토글이 기본 꺼짐으로 보이고, 키가 없으면 숨긴다", async () => {
  const noKey = render(<LogoutConfirm storage="browser_vault" onCancel={() => {}} />);
  expect(screen.queryByRole("switch", { name: "이 기기에서 키도 지우기" })).toBeNull();
  noKey.unmount();

  seedDirectKey();
  const logout = vi.fn(async () => {});
  render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      logout={logout}
      preflightDeps={{
        orders: () => ({ openOrders: async () => ({ orders: [] }) }),
      }}
    />,
  );
  const toggle = screen.getByRole("switch", { name: "이 기기에서 키도 지우기" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toBe("공용 PC에서는 켜세요.");
  expect(screen.getByRole("button", { name: "로그아웃" }).className).toContain("btn-primary");
  expect(screen.getByRole("alertdialog").textContent).toContain("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("alertdialog").textContent).toContain("이 계정의 증권사 키를 이 기기에서 지웁니다");
  expect(screen.getByRole("button", { name: "키 지우고 로그아웃" }).className).toContain("btn-danger");

  fireEvent.click(screen.getByRole("button", { name: "키 지우고 로그아웃" }));
  await waitFor(() => expect(logout).toHaveBeenCalledWith({ clearDeviceKeys: true }));
});

test("LogoutConfirm: 미체결 주문 개수·0건·조회 실패를 정확히 안내한다", async () => {
  seedDirectKey();
  const openView = render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      preflightDeps={{
        orders: () => ({ openOrders: async () => ({ orders: [{ orderNo: "1" }, { orderNo: "2" }] }) }),
      }}
    />,
  );
  await waitFor(() => expect(screen.getByRole("alertdialog").textContent).toContain("미체결 주문 2건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다."));
  openView.unmount();

  const emptyView = render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      preflightDeps={{
        orders: () => ({ openOrders: async () => ({ orders: [] }) }),
      }}
    />,
  );
  await waitFor(() => expect(screen.queryByText(/미체결 주문을 확인하는 중/)).toBeNull());
  expect(screen.getByRole("alertdialog").textContent).not.toContain("미체결");
  emptyView.unmount();

  render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      preflightDeps={{
        orders: () => ({ openOrders: async () => { throw new Error("timeout"); } }),
      }}
    />,
  );
  await waitFor(() => expect(screen.getByRole("alertdialog").textContent).toContain("미체결 주문을 확인하지 못했습니다. 로그아웃해도 이미 낸 주문은 취소되지 않습니다."));
});

test("LogoutConfirm: 키 삭제 실패 시 대화상자를 유지하고 실패 사유를 alert로 표시하며 로그아웃하지 않는다", async () => {
  seedDirectKey();
  const onDone = vi.fn();
  render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      onDone={onDone}
      logout={async () => {
        throw new Error("브라우저 금고에서 키를 지우지 못했습니다.");
      }}
      preflightDeps={{
        orders: () => ({ openOrders: async () => ({ orders: [] }) }),
      }}
    />,
  );
  fireEvent.click(screen.getByRole("switch", { name: "이 기기에서 키도 지우기" }));
  fireEvent.click(screen.getByRole("button", { name: "키 지우고 로그아웃" }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("브라우저 금고에서 키를 지우지 못했습니다.");
  expect(screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" })).toBeTruthy();
  expect(onDone).not.toHaveBeenCalled();
  expect(useAccountStore.getState().status).toEqual(SIGNED_IN);
});

test("LogoutConfirm: 로그아웃 진행 중 Esc를 눌러도 확인 창이 닫히지 않는다", async () => {
  let releaseLogout!: () => void;
  const onCancel = vi.fn();
  render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={onCancel}
      logout={() => new Promise<void>((resolve) => { releaseLogout = resolve; })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" })).toBeTruthy();

  await act(async () => {
    releaseLogout();
    await Promise.resolve();
  });
});

test("LogoutConfirm: 계좌 키가 발급 중일 때는 확인 중 상태를 유지하다 ready가 되면 미체결을 조회한다", async () => {
  const keyId = "K".repeat(43);
  useKeyPresenceStore.setState({
    vault: { type: "keys", count: 1 },
    engine: "ready",
    listings: [{ id: keyId, broker: "kis", alias: "한투", disabled: false }],
    keys: [
      {
        id: keyId,
        broker: "kis",
        alias: "한투",
        view: { type: "issuing" },
        owner: "pending",
        ownerDetail: null,
        account: "50112233-01",
        disabled: false,
      },
    ],
    appOnlyAccounts: [],
  });
  const openOrders = vi.fn(async () => ({ orders: [{ orderNo: "0001" }] }));
  render(
    <LogoutConfirm
      storage="browser_vault"
      onCancel={() => {}}
      preflightDeps={{
        orders: () => ({ openOrders }),
        isBrokerDirectHere: () => true,
      }}
    />,
  );

  expect(openOrders).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog").textContent).toContain("미체결 주문을 확인하는 중입니다.");

  act(() => {
    useKeyPresenceStore.setState({
      keys: [
        {
          id: keyId,
          broker: "kis",
          alias: "한투",
          view: { type: "ready" },
          owner: "owned",
          ownerDetail: null,
          account: "50112233-01",
          disabled: false,
        },
      ],
    });
  });

  await waitFor(() => {
    expect(screen.getByRole("alertdialog").textContent).toContain("미체결 주문 1건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다.");
  });
  expect(openOrders).toHaveBeenCalledWith("kis:50112233-01");
});

const SAMPLE_MY_LEVEL: MyLevelSummary = {
  isOperator: false,
  level: 16,
  score: 68,
  currentLevelScore: 68,
  nextLevelScore: 76,
  pointsToNextLevel: 8,
  todayAttendancePoints: 1,
  todayAttendanceMax: 1,
  todayWritingPoints: 2,
  todayWritingMax: 3,
  attendanceDays: 42,
  postCount: 6,
  commentCount: 14,
  editorPickCount: 1,
};

const serveLevel = (summary: MyLevelSummary) => stubFetch(({ pathname }) => ({ body: pathname === "/v1/community/me/level" ? summary : { notifications: [], broadcasts: [], unreadCount: 0 } }));

test("일반 사용자는 레벨과 남은 점수를 한 줄로 보이고 단추 아바타는 그대로다", async () => {
  serveLevel(SAMPLE_MY_LEVEL);
  await openPopover();
  expect(await screen.findByText("레벨 16, 다음까지 8점")).toBeTruthy();
  expect(popover()!.querySelectorAll(".ch-av-bar")).toHaveLength(40);
  expect(trigger().querySelector(".ch-av")).toBeNull();
});

test("최고 레벨은 남은 점수를 보이지 않는다", async () => {
  serveLevel({ ...SAMPLE_MY_LEVEL, level: 50, score: 700, currentLevelScore: 637, nextLevelScore: null, pointsToNextLevel: null });
  await openPopover();
  expect(await screen.findByText("레벨 50, 최고 레벨")).toBeTruthy();
});

test("운영자는 레벨 대신 운영자로 보인다", async () => {
  stubFetch(() => ({ body: {} }));
  useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: SIGNED_IN.accountId });
  await openPopover();
  expect(popover()?.querySelector('.ch-av[data-avatar-kind="operator"]')).toBeTruthy();
  expect(popover()?.textContent).toContain("운영자");
});
