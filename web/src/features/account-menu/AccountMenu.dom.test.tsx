// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderElement, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router";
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
import { useCoachStore } from "../coach/coachStore";
import { AccountMenuBody } from "./AccountMenu";
import { AccountMenuButton } from "./AccountMenuButton";
import { accountMenuView } from "./accountMenuView";
import { LogoutConfirm } from "./LogoutConfirm";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const render = (ui: ReactElement, path = "/") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderElement(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          {children}
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
};

beforeEach(() => {
  installDomShims();
  useCoachStore.getState().reset();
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

const openMenu = () => {
  render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
};

test("단추는 aria-expanded로 열림을 알리고 role=menu를 연다", () => {
  render(<AccountMenuButton />);
  const button = screen.getByTestId("account-menu-button");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();
});

test("↑↓로 항목 사이를 옮기고 Esc는 단추로 초점을 돌린다", () => {
  openMenu();
  const items = screen.getAllByRole("menuitem");
  items[0]!.focus();
  fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(items[1]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId("account-menu-button"));
});

test("로그아웃은 한 단계 확인을 거치고 취소하면 메뉴로 돌아온다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  const confirm = screen.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  expect(confirm.textContent).toContain("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  expect(confirm.textContent).not.toMatch(/게이트웨이|키움|한투|점검/);
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("menuitem", { name: "로그아웃" })).toBeTruthy();
});

test("정한 닉네임이 바뀌면 아바타 이니셜과 메뉴 제목이 갱신된다", () => {
  openMenu();
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("네이버 계정 계정 메뉴");
  act(() => {
    useSessionProfileStore.setState({ chosenNickname: "수진" });
  });
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")?.textContent).toBe("수");
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("수진 계정 메뉴");
  expect(screen.getByRole("menu", { name: "계정 메뉴" }).textContent).toContain("수진");
});

test("local_only는 톱니 단추이고 로그아웃이 없다", () => {
  useAccountStore.setState({ status: { state: "local_only" } });
  openMenu();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("설정");
  expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
});

test("화면 안내 다시 보기는 전체 페이지에서 작업 영역으로 옮기고 안내를 요청한다", () => {
  render(<AccountMenuButton />, "/heatmap");
  fireEvent.click(screen.getByTestId("account-menu-button"));
  fireEvent.click(screen.getByRole("menuitem", { name: "화면 안내 다시 보기" }));
  expect(useCoachStore.getState().state.kind).toBe("pending-replay");
  expect(screen.getByTestId("where").textContent).toBe("/chart");
});

test("로그아웃 확인을 취소하면 로그아웃 항목으로 초점이 돌아온다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "로그아웃" }));
});

test("로그아웃 확인에서 Esc는 확인만 취소하고 메뉴는 남긴다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
});

test("Tab으로 메뉴 밖으로 나가면 메뉴가 닫힌다", () => {
  openMenu();
  const items = screen.getAllByRole("menuitem");
  fireEvent.keyDown(items[0]!, { key: "Tab" });
  expect(screen.queryByRole("menu")).toBeNull();
});

test("시트에서는 선택한 테마가 data-selected로 표시된다", () => {
  const view = accountMenuView({ status: SIGNED_IN, link: null, publicMode: true, chosenNickname: null })!;
  render(<AccountMenuBody view={view} onDone={() => {}} sheet showReplay={false} />);
  const pressed = screen.getAllByRole("button").filter((button) => button.getAttribute("aria-pressed") === "true");
  expect(pressed).toHaveLength(1);
  expect(pressed[0]!.hasAttribute("data-selected")).toBe(true);
});

test("계정 상태를 모르면 설정 전용 메뉴가 나온다", () => {
  useAccountStore.setState({ status: null });
  openMenu();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("설정");
  expect(screen.getByRole("menuitem", { name: /증권사 · 계좌/ })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
});

test("설정 단축키 힌트는 실제 바인딩에서 나온다", () => {
  openMenu();
  expect(screen.getByRole("menuitem", { name: /화면 설정/ }).querySelector("kbd")?.textContent).toBe("Alt+,");
  expect(screen.getByRole("menuitem", { name: /증권사 · 계좌/ }).querySelector("kbd")).toBeNull();
});

test("F21: 메뉴가 열린 상태에서 disabled가 true였다가 다시 false가 돼도 메뉴가 저절로 다시 열리지 않는다", () => {
  const view = render(<AccountMenuButton disabled={false} />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();

  view.rerender(<AccountMenuButton disabled={true} />);
  expect(screen.queryByRole("menu")).toBeNull();

  view.rerender(<AccountMenuButton disabled={false} />);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-expanded")).toBe("false");
});

test("F7: 메뉴가 열린 상태에서 로그아웃(view=null)을 거쳐 재로그인해도 메뉴가 저절로 다시 열리지 않는다", () => {
  render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();

  act(() => {
    useAccountStore.setState({ status: { state: "signed_out" } });
  });
  expect(screen.queryByTestId("account-menu-button")).toBeNull();

  act(() => {
    useAccountStore.setState({ status: SIGNED_IN });
  });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-expanded")).toBe("false");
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

test("PC 계정 메뉴는 공개 로그인 일반 사용자에게 레벨 카드·오늘 점수·점수 기준을 보이고 트리거 아바타는 유지한다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/me/level") return { body: SAMPLE_MY_LEVEL };
    return { body: {} };
  });

  render(<AccountMenuButton />);
  const trigger = screen.getByTestId("account-menu-button");
  expect(trigger.querySelector(".ch-av")).toBeNull();
  expect(trigger.querySelector(".acct-avatar")).toBeTruthy();

  fireEvent.click(trigger);
  const levelCard = await screen.findByTestId("account-menu-level");
  expect(levelCard.textContent).toContain("16");
  expect(levelCard.textContent).toContain("다음 레벨까지 8점");
  expect(levelCard.textContent).toContain("오늘 받은 점수");
  expect(levelCard.textContent).toContain("출석 1/1 · 글과 댓글 2/3");
  expect(levelCard.textContent).toContain("점수 기준");
  expect(levelCard.textContent).toContain("하루 한 번 접속 1점");
  expect(levelCard.textContent).toContain("글 2점, 댓글 1점 (하루 3점까지)");
  expect(levelCard.textContent).toContain("채팅은 점수가 없습니다");
  expect(levelCard.textContent).toContain("지운 글과 가려진 글의 점수는 뺍니다");
  expect(levelCard.querySelectorAll(".ch-av-bar")).toHaveLength(40);

  const summary = levelCard.querySelector("summary")!;
  const items = screen.getAllByRole("menuitem");
  items[0]!.focus();
  fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(summary);
  fireEvent.keyDown(summary, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[0]);
});

test("Lv.50 계정은 남은 점수 대신 최고 레벨입니다를 보이고 운영자는 레벨 대신 운영자 아이콘을, 시트 메뉴는 기본 머리를 보인다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/me/level") {
      return {
        body: {
          ...SAMPLE_MY_LEVEL,
          level: 50,
          score: 700,
          currentLevelScore: 637,
          nextLevelScore: null,
          pointsToNextLevel: null,
        } satisfies MyLevelSummary,
      };
    }
    return { body: {} };
  });

  const maxView = render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  const levelCard = await screen.findByTestId("account-menu-level");
  expect(levelCard.textContent).toContain("최고 레벨입니다");
  expect(levelCard.textContent).not.toContain("다음 레벨까지");
  maxView.unmount();

  useSessionCapabilitiesStore.setState({ catalogEditor: true, roles: ["operator"], accountId: SIGNED_IN.accountId });
  const opView = render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  const operatorHead = await screen.findByTestId("account-menu-operator");
  expect(operatorHead.querySelector('.ch-av[data-avatar-kind="operator"]')).toBeTruthy();
  expect(operatorHead.textContent).toContain("운영자");
  expect(screen.queryByTestId("account-menu-level")).toBeNull();
  opView.unmount();

  useSessionCapabilitiesStore.setState({ catalogEditor: false, roles: [], accountId: SIGNED_IN.accountId });
  const view = accountMenuView({ status: SIGNED_IN, link: null, publicMode: true, chosenNickname: null })!;
  render(<AccountMenuBody view={view} onDone={() => {}} sheet showReplay={false} />);
  expect(screen.queryByTestId("account-menu-level")).toBeNull();
  expect(screen.queryByTestId("account-menu-operator")).toBeNull();
});
