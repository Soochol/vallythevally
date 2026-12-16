// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { VAULT_READY_TIMEOUT_MS } from "../../vault-client/vaultFrame";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { ACCOUNT_REVEAL_KEY, readReveal, useAccountReveal } from "./accountReveal";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import { DirectKeysPanel } from "./DirectKeysPanel";
import { useSelectionStore } from "../../stores/selection";
import { AccountAddDetail } from "./AccountAddDetail";
import { AccountDetail } from "./AccountDetail";
import { IpDetail } from "./IpDetail";
import { VaultSyncDetail } from "./VaultSyncDetail";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const VAULT = { url: "https://vault.tikk.test/vault.html", origin: "https://vault.tikk.test" };
const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const D = "D".repeat(43);
const E = "E".repeat(43);
const state = () => useKeyPresenceStore.getState();

const calls: string[] = [];
const controls: DirectControls = {
  takeover: (id) => void calls.push(`takeover:${id}`),
  keepOff: (id) => void calls.push(`keepOff:${id}`),
  resume: (id) => void calls.push(`resume:${id}`),
  retry: (id) => void calls.push(`retry:${id}`),
  reconnect: () => void calls.push("reconnect"),
  checkIp: async () => null,
  clearKeys: async () => undefined,
};

function seed() {
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([
    { id: A, broker: "kiwoom", alias: "주계좌" },
    { id: B, broker: "kiwoom", alias: "받는중" },
    { id: C, broker: "kiwoom", alias: "다른곳" },
    { id: D, broker: "kiwoom", alias: "거절" },
    { id: E, broker: "kiwoom", alias: "끔", disabled: true },
  ]);
  state().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
  state().receiveEvent({ type: "key", key: B, view: { type: "issuing" } });
  state().receiveEvent({ type: "key", key: C, view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 5 } });
  state().receiveEvent({ type: "key", key: D, view: { type: "blocked", reason: "token_rejected", sinceMs: 5 } });
  state().receiveEvent({ type: "key", key: E, view: { type: "disabled" } });
  state().receiveEvent({ type: "key_account", key: A, account: "5012345611" });
  state().receiveEvent({ type: "key_account", key: B, account: "6098765411" });
  state().setOwner(A, "owned");
  state().setOwner(B, "owned");
  state().setOwner(C, "elsewhere", { place: "app" });
  state().setOwner(D, "owned");
}

beforeEach(() => {
  enabled.value = true;
  calls.length = 0;
  installDirectControls(controls);
  useAccountReveal.getState().setAll(false);
  useSelectionStore.setState({ dialog: null });
  useWizardStore.getState().hide();
  seed();
});

const renderTab = () => renderWithProviders(<DirectKeysPanel />);

const rowOf = (alias: string) => screen.getByText(alias).closest("[data-testid='direct-key-row']") as HTMLElement;
const stateOf = (alias: string) => within(rowOf(alias)).queryByTestId("direct-key-state");
const accountOf = (alias: string) => within(rowOf(alias)).getByTestId("direct-key-account").textContent;
const place = () => {
  const dialog = useSelectionStore.getState().dialog;
  return dialog?.kind === "system-settings" ? dialog.place : null;
};
const detailPlace = (detail: unknown) => ({ at: "detail", detail });

test("계좌마다 한 줄이고, 정상 줄에는 보이는 상태 글이 없으며 문제 줄에만 짧은 글과 해결이 있다", () => {
  renderTab();
  expect(screen.getAllByTestId("direct-key-row")).toHaveLength(5);
  expect(stateOf("주계좌")!.className).toBe("sr-only");
  expect(within(rowOf("주계좌")).queryByRole("button", { name: /해결/ })).toBeNull();
  expect(stateOf("받는중")!.textContent).toBe("연결 중");
  expect(within(rowOf("받는중")).queryByRole("button", { name: /해결/ })).toBeNull();
  expect(stateOf("다른곳")!.textContent).toBe("다른 곳에서 쓰는 중");
  expect(stateOf("거절")!.textContent).toBe("키 확인 필요");
  expect(stateOf("끔")!.textContent).toBe("쓰지 않음");
  expect(screen.getByTestId("direct-keys").textContent).not.toContain("198");
  expect(document.querySelector("iframe")).toBeNull();
});

test("해결은 문제에 맞는 길로 가고, 키 확인 필요는 그 계좌의 상세를 연다", () => {
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "다른곳 해결" }));
  fireEvent.click(screen.getByRole("button", { name: "끔 해결" }));
  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_lost", sinceMs: 5 } }));
  fireEvent.click(screen.getByRole("button", { name: "받는중 해결" }));
  expect(calls).toEqual([`takeover:${C}`, `resume:${E}`, `retry:${B}`]);
  expect(place()).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "거절 해결" }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: D }));
});

test("IP가 막히면 줄에 IP 등록 필요가 뜨고 해결이 IP 상세를 열며, 풀리면 증권사 · 계좌로 돌아간다", () => {
  renderTab();
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  expect(stateOf("주계좌")!.textContent).toBe("IP 등록 필요");
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "주계좌 해결" }));
  expect(place()).toEqual(detailPlace({ kind: "ip" }));

  const detail = renderWithProviders(<IpDetail />);
  fireEvent.click(within(detail.container).getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual(["reconnect"]);
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "running" } }));
  expect(place()).toEqual({ at: "menu", menu: "kiwoom" });
});

test("키 스위치는 켜면 이 기기에서 쓰고, 끄면 쓰지 않기와 다시 쓰기 명령을 부른다", () => {
  renderTab();
  expect(screen.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", { name: "끔 이 기기에서 쓰기" }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" }));
  fireEvent.click(screen.getByRole("switch", { name: "끔 이 기기에서 쓰기" }));
  expect(calls).toEqual([`keepOff:${A}`, `resume:${E}`]);
});

test("키 교체 · 삭제는 그 계좌의 상세를, 머리 단추는 다른 기기에서도 쓰기와 IP 상세를 연다", () => {
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "받는중 키 교체 · 삭제" }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: B }));
  fireEvent.click(screen.getByRole("button", { name: "다른 기기에서도 쓰기" }));
  expect(place()).toEqual(detailPlace({ kind: "vault-sync" }));
  fireEvent.click(screen.getByRole("button", { name: "이 PC IP 확인" }));
  expect(place()).toEqual(detailPlace({ kind: "ip" }));
  expect(screen.queryAllByRole("menu")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: /더 보기/ })).toBeNull();
});

test("계좌번호는 처음에 가려지고, 줄 단추는 그 줄만 머리 단추는 모든 줄을 바꾸며 이 브라우저에만 남는다", () => {
  const api = stubFetch(() => undefined);
  renderTab();
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "주계좌 계좌번호 보이기" }));
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).not.toContain("5012345");

  fireEvent.click(screen.getByRole("button", { name: "계좌번호 보이기" }));
  expect(accountOf("받는중")).toBe("6098-7654");
  fireEvent.click(screen.getByRole("button", { name: "받는중 계좌번호 가리기" }));
  expect(accountOf("받는중")).toBe("****-**54");
  expect(accountOf("주계좌")).toBe("5012-3456");

  fireEvent.click(screen.getByRole("button", { name: "계좌번호 보이기" }));
  fireEvent.click(screen.getByRole("button", { name: "계좌번호 가리기" }));
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();
  expect(api.calls).toEqual([]);
});

test("이름이 같은 키 두 개는 따로 보이고, 이름을 바꿔도 보이기 설정이 남는다", () => {
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }, { id: B, broker: "kiwoom", alias: "주계좌" }]));
  renderTab();
  const accounts = () => screen.getAllByTestId("direct-key-account").map((node) => node.textContent);
  fireEvent.click(screen.getAllByRole("button", { name: "주계좌 계좌번호 보이기" })[0]!);
  expect(accounts()).toEqual(["5012-3456", "****-**54"]);
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "새 이름" }, { id: B, broker: "kiwoom", alias: "주계좌" }]));
  expect(accounts()).toEqual(["5012-3456", "****-**54"]);
});

test("이름이 같은 앱 전용 줄 두 개도 따로 보이고 계좌번호는 저장하지 않는다", () => {
  const spy = vi.spyOn(console, "error");
  act(() => state().receiveKeys([], [
    { id: A, broker: "kis", brokerAccount: "12345678-01", alias: "보조" },
    { id: B, broker: "kis", brokerAccount: "87654321-01", alias: "보조" },
  ]));
  renderTab();
  fireEvent.click(screen.getAllByRole("button", { name: "보조 계좌번호 보이기" })[0]!);
  expect(screen.getAllByTestId("direct-key-account").map((node) => node.textContent)).toEqual(["12345678-01", "****-**21"]);
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).not.toContain("12345678");
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

test("이름 기준으로 남은 옛 보이기 설정은 가린 상태로 읽는다", () => {
  localStorage.setItem(ACCOUNT_REVEAL_KEY, JSON.stringify({ all: true, except: ["kiwoom:주계좌"] }));
  expect(readReveal()).toEqual({ all: false, except: [] });
  localStorage.setItem(ACCOUNT_REVEAL_KEY, JSON.stringify({ all: true, except: [A] }));
  expect(readReveal()).toEqual({ all: true, except: [A] });
});

test("웹에서 주문할 수 없는 증권사 줄은 주문은 앱에서만 말하고 쓰기 스위치가 없다", () => {
  act(() => state().receiveKeys([], [{ id: A, broker: "kis", brokerAccount: "12345678-01", alias: "보조" }]));
  renderTab();
  expect(rowOf("보조").textContent).toContain("주문은 앱에서");
  expect(accountOf("보조")).toBe("****-**78");
  expect(screen.queryByRole("switch", { name: "보조 이 기기에서 쓰기" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "보조 계좌번호 보이기" }));
  expect(accountOf("보조")).toBe("12345678-01");
  fireEvent.click(screen.getByRole("button", { name: "보조 키 교체 · 삭제" }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: A }));
});

test("계좌가 없으면 빈 상태 한 장이고 머리 단추가 없으며 계좌 연결은 마법사를 연다", () => {
  act(() => state().receiveKeys([]));
  renderTab();
  expect(screen.getByTestId("direct-keys").textContent).toBe("연결된 계좌가 없습니다계좌 연결");
  expect(screen.queryByTestId("direct-head-actions")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(place()).toBeNull();
});

test("계좌가 있을 때의 계좌 연결은 계좌 연결 상세를 열고, 그 상세가 금고가 답하지 않으면 알린다", () => {
  vi.useFakeTimers();
  try {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
    expect(place()).toEqual(detailPlace({ kind: "account-add" }));
    const detail = renderWithProviders(<AccountAddDetail vault={VAULT} />);
    expect(within(detail.container).getByTitle("증권사 키 금고").getAttribute("src")).toBe(VAULT.url);
    act(() => {
      vi.advanceTimersByTime(VAULT_READY_TIMEOUT_MS + 1);
    });
    expect(within(detail.container).getByRole("alert").textContent).toContain("금고를 열지 못했습니다");
  } finally {
    vi.useRealTimers();
  }
});

test("계좌 상세와 다른 기기에서도 쓰기 상세는 금고 칸을 하나 열고, 계좌 상세에는 그 계좌의 증권사만 보낸다", () => {
  const account = renderWithProviders(<AccountDetail vault={VAULT} keyId={D} />);
  const frame = within(account.container).getByTitle("증권사 키 금고") as HTMLIFrameElement;
  expect(frame.getAttribute("allow")).toBe("clipboard-read");
  expect(account.container.querySelectorAll("iframe")).toHaveLength(1);
  account.unmount();
  const sync = renderWithProviders(<VaultSyncDetail vault={VAULT} />);
  expect(within(sync.container).getByTestId("vault-sync")).toBeTruthy();
  expect(sync.container.querySelectorAll("iframe")).toHaveLength(1);
  sync.unmount();
  const missing = renderWithProviders(<AccountDetail vault={VAULT} keyId={"Z".repeat(43)} />);
  expect(missing.container.querySelector("iframe")).toBeNull();
});

test("엔진이 뜨는 중이거나 뜨지 못하면 빈 상태와 갈라 말한다", () => {
  act(() => {
    state().setEngine("off");
    state().setEngine("starting");
  });
  const { unmount } = renderTab();
  expect(screen.getByRole("status").textContent).toBe("불러오는 중");
  act(() => state().setEngine("unavailable"));
  expect(screen.getByRole("alert").textContent).toContain("직접 연결을 시작하지 못했습니다");
  unmount();
});

test("meta가 꺼져 있으면 아무것도 그리지 않고, 계좌 줄 말고는 낱말 규칙을 지킨다", () => {
  const { container, unmount } = renderTab();
  const texts = [...container.querySelectorAll("*")].filter((node) => node.children.length === 0 && !node.closest("[data-testid='direct-key-row']")).map((node) => node.textContent ?? "");
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  unmount();
  enabled.value = false;
  expect(renderTab().container.textContent).toBe("");
});
