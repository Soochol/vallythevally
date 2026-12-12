// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { lightMode } from "../../feed/direct/lightMode";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { VAULT_READY_TIMEOUT_MS } from "../../vault-client/vaultFrame";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { ACCOUNT_REVEAL_KEY, readReveal, useAccountReveal } from "./accountReveal";
import { BrokerHeadMenu } from "./BrokerHeadMenu";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import { DirectKeysPanel } from "./DirectKeysPanel";
import { IpDialog } from "./IpDialog";
import { useIpDialog } from "./ipDialog";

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
  lightMode.set(false);
  useAccountReveal.getState().setAll(false);
  useIpDialog.getState().hide();
  useWizardStore.getState().hide();
  seed();
});

const renderTab = () =>
  renderWithProviders(
    <>
      <BrokerHeadMenu vault={VAULT} />
      <DirectKeysPanel vault={VAULT} />
      <IpDialog />
    </>,
  );

const rowOf = (alias: string) => screen.getByText(alias).closest("[data-testid='direct-key-row']") as HTMLElement;
const stateOf = (alias: string) => within(rowOf(alias)).queryByTestId("direct-key-state");
const accountOf = (alias: string) => within(rowOf(alias)).getByTestId("direct-key-account").textContent;
const openMenu = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const choose = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));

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

test("해결은 문제에 맞는 길로 간다", () => {
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "다른곳 해결" }));
  fireEvent.click(screen.getByRole("button", { name: "끔 해결" }));
  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_lost", sinceMs: 5 } }));
  fireEvent.click(screen.getByRole("button", { name: "받는중 해결" }));
  expect(calls).toEqual([`takeover:${C}`, `resume:${E}`, `retry:${B}`]);

  fireEvent.click(screen.getByRole("button", { name: "거절 해결" }));
  expect(screen.getByRole("dialog", { name: "키 교체 · 삭제" })).toBeTruthy();
  expect(document.querySelector("iframe")!.getAttribute("allow")).toBe("clipboard-read");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(document.querySelector("iframe")).toBeNull();
});

test("IP가 막히면 줄에 IP 등록 필요가 뜨고 해결이 IP 창을 열며, 풀리면 창이 닫힌다", () => {
  renderTab();
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  expect(stateOf("주계좌")!.textContent).toBe("IP 등록 필요");
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "주계좌 해결" }));
  const dialog = screen.getByRole("dialog", { name: "이 PC IP 확인" });
  fireEvent.click(within(dialog).getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual(["reconnect"]);
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "running" } }));
  expect(screen.queryByRole("dialog", { name: "이 PC IP 확인" })).toBeNull();
});

test("줄 메뉴의 스위치는 쓰지 않기와 다시 쓰기 명령을 부른다", () => {
  renderTab();
  openMenu("주계좌 더 보기");
  expect(screen.getByRole("menuitem", { name: "키 교체 · 삭제" })).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "이 키 쓰지 않기" }));
  openMenu("주계좌 더 보기");
  openMenu("끔 더 보기");
  fireEvent.click(screen.getByRole("switch", { name: "이 키 쓰지 않기" }));
  expect(calls).toEqual([`keepOff:${A}`, `resume:${E}`]);
});

test("계좌번호는 처음에 가려지고, 줄 메뉴는 그 줄만 탭 머리는 모든 줄을 바꾸며 이 브라우저에만 남는다", () => {
  const api = stubFetch(() => undefined);
  renderTab();
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();

  openMenu("주계좌 더 보기");
  choose("계좌번호 보이기");
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).not.toContain("5012345");

  openMenu("증권사 · 계좌 더 보기");
  choose("계좌번호 보이기");
  expect(accountOf("받는중")).toBe("6098-7654");
  openMenu("받는중 더 보기");
  choose("계좌번호 가리기");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(accountOf("주계좌")).toBe("5012-3456");

  openMenu("증권사 · 계좌 더 보기");
  choose("계좌번호 보이기");
  openMenu("증권사 · 계좌 더 보기");
  choose("계좌번호 가리기");
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();
  expect(api.calls).toEqual([]);
});

test("이름이 같은 키 두 개는 따로 보이고, 이름을 바꿔도 보이기 설정이 남는다", () => {
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }, { id: B, broker: "kiwoom", alias: "주계좌" }]));
  renderTab();
  const accounts = () => screen.getAllByTestId("direct-key-account").map((node) => node.textContent);
  fireEvent.click(screen.getAllByRole("button", { name: "주계좌 더 보기" })[0]!);
  choose("계좌번호 보이기");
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
  fireEvent.click(screen.getAllByRole("button", { name: "보조 더 보기" })[0]!);
  choose("계좌번호 보이기");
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

test("웹에서 주문할 수 없는 증권사 줄은 주문은 앱에서만 말하고 쓰지 않기 스위치가 없다", () => {
  act(() => state().receiveKeys([], [{ id: A, broker: "kis", brokerAccount: "12345678-01", alias: "보조" }]));
  renderTab();
  expect(rowOf("보조").textContent).toContain("주문은 앱에서");
  expect(accountOf("보조")).toBe("****-**78");
  openMenu("보조 더 보기");
  expect(screen.queryByRole("switch", { name: "이 키 쓰지 않기" })).toBeNull();
  choose("계좌번호 보이기");
  expect(accountOf("보조")).toBe("12345678-01");
});

test("탭 머리의 가벼운 모드는 기본 꺼짐이고 켜면 기기 설정이 바뀐다", () => {
  renderTab();
  openMenu("증권사 · 계좌 더 보기");
  const light = screen.getByTestId("direct-light-mode-switch");
  expect(light.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(light);
  expect(lightMode.on()).toBe(true);
  expect(light.getAttribute("aria-checked")).toBe("true");
});

test("계좌가 없으면 빈 상태 한 장이고 탭 머리 메뉴가 없으며 계좌 연결은 마법사를 연다", () => {
  act(() => state().receiveKeys([]));
  renderTab();
  expect(screen.getByTestId("direct-keys").textContent).toBe("연결된 계좌가 없습니다계좌 연결");
  expect(screen.queryByRole("button", { name: "증권사 · 계좌 더 보기" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
  expect(useWizardStore.getState().open).toBe(true);
});

test("계좌가 있을 때의 계좌 연결은 금고 칸을 창으로 열고, 금고가 답하지 않으면 알린다", () => {
  vi.useFakeTimers();
  try {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
    const dialog = screen.getByRole("dialog", { name: "계좌 연결" });
    expect(within(dialog).getByTitle("증권사 키 금고").getAttribute("src")).toBe(VAULT.url);
    act(() => {
      vi.advanceTimersByTime(VAULT_READY_TIMEOUT_MS + 1);
    });
    expect(within(dialog).getByRole("alert").textContent).toContain("금고를 열지 못했습니다");
  } finally {
    vi.useRealTimers();
  }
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
  const { container, unmount } = renderWithProviders(<DirectKeysPanel vault={VAULT} />);
  const texts = [...container.querySelectorAll("*")].filter((node) => node.children.length === 0 && !node.closest("[data-testid='direct-key-row']")).map((node) => node.textContent ?? "");
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  unmount();
  enabled.value = false;
  expect(renderWithProviders(<DirectKeysPanel vault={VAULT} />).container.textContent).toBe("");
});
