// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { ACCOUNT_REVEAL_KEY, readReveal, useAccountReveal } from "./accountReveal";
import { FORBIDDEN_WORDS, SEATS_FIGURE_HINT } from "../../vault-client/directFeedCopy";
import { DirectKeysPanel } from "./DirectKeysPanel";
import { useSelectionStore } from "../../stores/selection";
import { useCheckedIp } from "./checkedIp";
import { usableSeatTotal } from "./brokerRows";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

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
  useCheckedIp.getState().setIp(null);
  useSelectionStore.setState({ dialog: null });
  useWizardStore.getState().hide();
  seed();
});

const renderTab = () => renderWithProviders(<DirectKeysPanel />);

const rowOf = (alias: string) => screen.getByText(alias).closest("[data-testid='direct-key-row']") as HTMLElement;
const stateOf = (alias: string) => within(rowOf(alias)).queryByTestId("direct-key-state");
const lineOf = (alias: string) => rowOf(alias).querySelector(".bk-line");
const targetOf = (alias: string) => rowOf(alias).querySelector(".bk-lane-to b")?.textContent;
const accountOf = (alias: string) => within(rowOf(alias)).getByTestId("direct-key-account").textContent;
const seatTotal = () => screen.getByTestId("direct-seat-total").textContent;
const place = () => {
  const dialog = useSelectionStore.getState().dialog;
  return dialog?.kind === "system-settings" ? dialog.place : null;
};
const detailPlace = (detail: unknown) => ({ at: "detail", detail });

test("연결된 계좌는 이어진 선과 키움 직접, 실시간 198종목을 보이고 종목 수는 쓰는 키 수에 198을 곱한 값이다", () => {
  renderTab();
  expect(screen.getAllByTestId("direct-key-row")).toHaveLength(5);
  expect(targetOf("주계좌")).toBe("키움 직접");
  expect(stateOf("주계좌")!.textContent).toBe("실시간 198종목");
  expect(rowOf("주계좌").dataset.link).toBe("direct");
  expect(lineOf("주계좌")!.hasAttribute("data-linked")).toBe(true);
  expect(within(rowOf("주계좌")).queryByRole("button", { name: /쓰는 중|확인 필요|쓰지 않음|연결/ })).toBeNull();
  expect(seatTotal()).toBe("198종목");
  expect(screen.getByText("실시간으로 볼 수 있는 종목 수")).toBeTruthy();
  expect(screen.getByText("키움 계좌를 하나 더 연결하면 198종목씩 늘어납니다")).toBeTruthy();
  expect(document.querySelector("iframe")).toBeNull();

  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "ready" } }));
  expect(seatTotal()).toBe("396종목");
  expect(screen.getAllByText("실시간 198종목")).toHaveLength(2);
});

test("끊긴 줄은 끊긴 선과 tikk 중계 아래 지금 이유를 말하고 선 모양이 연결됨과 다르다", () => {
  renderTab();
  for (const [alias, reason] of [["받는중", "연결 중"], ["다른곳", "다른 곳에서 쓰는 중"], ["거절", "키 확인 필요"], ["끔", "쓰지 않음"]] as const) {
    expect(targetOf(alias), alias).toBe("tikk 중계");
    expect(stateOf(alias)!.textContent, alias).toBe(reason);
    expect(rowOf(alias).dataset.link, alias).toBe("relay");
    expect(lineOf(alias)!.hasAttribute("data-linked"), alias).toBe(false);
    expect(within(rowOf(alias)).queryByText(/직접|실시간/), alias).toBeNull();
  }
  expect(within(rowOf("받는중")).queryByRole("button", { name: /연결 중/ })).toBeNull();
  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_lost", sinceMs: 5 } }));
  expect(stateOf("받는중")!.textContent).toBe("다시 연결 필요");
});

test("IP 등록이 필요하면 모든 줄이 IP 등록 필요로 끊기고 쓸 수 있는 종목 수는 0종목이다", () => {
  renderTab();
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  expect(stateOf("주계좌")!.textContent).toBe("IP 등록 필요");
  expect(targetOf("주계좌")).toBe("tikk 중계");
  expect(lineOf("주계좌")!.hasAttribute("data-linked")).toBe(false);
  expect(seatTotal()).toBe("0종목");
  expect(screen.getByTestId("direct-seat-total").hasAttribute("data-off")).toBe(true);
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
});

test("자리 수 계산은 풀이 돌고 소유하며 준비된 키움 키만 세고 키 하나에 198이다", () => {
  const ready = { type: "ready" as const };
  const key = (id: string, over: Record<string, unknown> = {}) => ({ id, broker: "kiwoom" as const, alias: id, view: ready, owner: "owned" as const, ownerDetail: null, account: null, disabled: false, ...over });
  const keys = [key("1"), key("2"), key("3", { owner: "elsewhere" }), key("4", { disabled: true }), key("5", { view: { type: "issuing" } }), key("6", { broker: "kis" })];
  expect(usableSeatTotal({ engine: "ready", pool: null, keys })).toBe(2 * 198);
  expect(usableSeatTotal({ engine: "ready", pool: { type: "running" }, keys })).toBe(2 * 198);
  expect(usableSeatTotal({ engine: "ready", pool: { type: "ip_registration_needed", sinceMs: 1 }, keys })).toBe(0);
  expect(usableSeatTotal({ engine: "starting", pool: null, keys })).toBe(0);
  expect(usableSeatTotal({ engine: "ready", pool: null, keys: [] })).toBe(0);
});

test("이유 글이 누르는 버튼이고 이유에 맞는 길로 가며, 키 확인 필요는 그 계좌의 상세를 연다", () => {
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "다른곳 다른 곳에서 쓰는 중" }));
  fireEvent.click(screen.getByRole("button", { name: "끔 쓰지 않음" }));
  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_lost", sinceMs: 5 } }));
  fireEvent.click(screen.getByRole("button", { name: "받는중 다시 연결 필요" }));
  expect(calls).toEqual([`takeover:${C}`, `resume:${E}`, `retry:${B}`]);
  expect(place()).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "거절 키 확인 필요" }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: D }));
});

test("IP가 막히면 이유 글이 IP 상세를 연다", () => {
  renderTab();
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  fireEvent.click(screen.getByRole("button", { name: "주계좌 IP 등록 필요" }));
  expect(place()).toEqual(detailPlace({ kind: "ip" }));
});

test("토스 키가 token_lost로 막히면 다른 곳에서 토스에 연결함을 보이고 누르면 다시 연결을 호출한다", () => {
  renderTab();
  const TOSS_ID = "T".repeat(43);
  act(() => {
    state().receiveKeys([{ id: TOSS_ID, broker: "toss", alias: "토스 계좌" }]);
    state().setOwner(TOSS_ID, "owned");
    state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "ready" } });
  });
  expect(seatTotal()).toBe("99종목");
  expect(screen.getByText("실시간 99건까지")).toBeTruthy();

  act(() => state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "blocked", reason: "token_lost", sinceMs: 9 } }));
  const retryButton = screen.getByRole("button", { name: "토스 계좌 다른 곳에서 토스에 연결함" });
  expect(retryButton.textContent).toBe("다른 곳에서 토스에 연결함");
  fireEvent.click(retryButton);
  expect(calls).toEqual([`retry:${TOSS_ID}`]);
});

test("키 스위치는 켜면 이 기기에서 쓰고, 끄면 쓰지 않기와 다시 쓰기 명령을 부른다", () => {
  renderTab();
  expect(screen.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("switch", { name: "끔 이 기기에서 쓰기" }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" }));
  fireEvent.click(screen.getByRole("switch", { name: "끔 이 기기에서 쓰기" }));
  expect(calls).toEqual([`keepOff:${A}`, `resume:${E}`]);
});

test("계좌 이름은 그 계좌의 상세를, 아래 줄은 IP와 다른 기기에서도 쓰기 상세를 열고 메뉴가 없다", () => {
  renderTab();
  fireEvent.click(within(rowOf("받는중")).getByRole("button", { name: /받는중/ }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: B }));
  fireEvent.click(screen.getByRole("button", { name: /^다른 기기에서도 쓰기/ }));
  expect(place()).toEqual(detailPlace({ kind: "vault-sync" }));
  fireEvent.click(screen.getByRole("button", { name: /^이 PC의 IP/ }));
  expect(place()).toEqual(detailPlace({ kind: "ip" }));
  expect(screen.queryAllByRole("menu")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: /더 보기/ })).toBeNull();
  expect(within(rowOf("받는중")).getByRole("button", { name: "받는중 키 교체 · 삭제" })).toBeTruthy();
});

test("IP는 확인 전이면 확인 전, 확인한 값이 있으면 그 값을 줄에 보이고 다른 기기 줄은 아는 상태만 보인다", () => {
  renderTab();
  expect(screen.getByTestId("ip-value").textContent).toBe("확인 전");
  expect(screen.queryByTestId("vault-sync-value")).toBeNull();
  act(() => useCheckedIp.getState().setIp("203.0.113.7"));
  expect(screen.getByTestId("ip-value").textContent).toBe("203.0.113.7");
});

test("계좌번호는 처음에 가려지고 아래 스위치가 모든 줄을 바꾸며 이 브라우저에만 남는다", () => {
  const api = stubFetch(() => undefined);
  renderTab();
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();
  const reveal = screen.getByRole("switch", { name: "계좌번호 보이기" });
  expect(reveal.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(reveal);
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(accountOf("받는중")).toBe("6098-7654");
  expect(reveal.getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).not.toContain("5012345");

  act(() => useAccountReveal.getState().toggleRow(B));
  expect(accountOf("받는중")).toBe("****-**54");
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(reveal.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(reveal);
  fireEvent.click(reveal);
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();
  expect(api.calls).toEqual([]);
});

test("이름이 같은 키 두 개는 따로 보이고, 이름을 바꿔도 보이기 설정이 남는다", () => {
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }, { id: B, broker: "kiwoom", alias: "주계좌" }]));
  renderTab();
  const accounts = () => screen.getAllByTestId("direct-key-account").map((node) => node.textContent);
  act(() => useAccountReveal.getState().toggleRow(A));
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
  act(() => useAccountReveal.getState().toggleRow(A));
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

test("앱 전용 줄은 주문은 앱에서만 말하고 선도 스위치도 연결 상태도 만들지 않는다", () => {
  act(() => state().receiveKeys([], [{ id: A, broker: "kis", brokerAccount: "12345678-01", alias: "보조" }]));
  renderTab();
  const row = rowOf("보조");
  expect(row.textContent).toContain("주문은 앱에서");
  expect(row.dataset.link).toBe("app_only");
  expect(row.querySelector(".bk-line")).toBeNull();
  expect(within(row).queryByText(/직접|tikk 중계|실시간/)).toBeNull();
  expect(accountOf("보조")).toBe("****-**78");
  expect(screen.queryByRole("switch", { name: "보조 이 기기에서 쓰기" })).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: /보조/ }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: A }));
  expect(seatTotal()).toBe("0종목");
});

test("계좌가 없으면 0종목과 빈 안내 한 장이고 아래 줄이 없으며 계좌 연결은 마법사를 연다", () => {
  act(() => state().receiveKeys([]));
  renderTab();
  expect(seatTotal()).toBe("0종목");
  expect(screen.getByText("연결된 계좌가 없습니다")).toBeTruthy();
  expect(screen.queryByTestId("direct-broker-links")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(place()).toBeNull();
});

test("계좌가 있을 때의 계좌 연결은 계좌 연결 상세를 연다", () => {
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
  expect(place()).toEqual(detailPlace({ kind: "account-add" }));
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
  expect(screen.getByText("연결된 계좌가 없습니다")).toBeTruthy();
  unmount();
});

test("meta가 꺼져 있으면 아무것도 그리지 않고, 계좌 줄 말고는 낱말 규칙을 지킨다", () => {
  const { container, unmount } = renderTab();
  const texts = [...container.querySelectorAll("*")]
    .filter((node) => node.children.length === 0 && !node.closest("[data-testid='direct-key-row']"))
    .map((node) => node.textContent ?? "")
    .filter((text) => text !== SEATS_FIGURE_HINT);
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  unmount();
  enabled.value = false;
  expect(renderTab().container.textContent).toBe("");
});
