// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { keepLateMinute, QUOTE_LATE_KEY } from "../../persist/quoteLateToday";
import { keepReconnect, RECONNECTS_KEY } from "../../persist/reconnectsToday";
import { formatKstClock } from "../../lib/time";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import type { SavedKeys } from "../../vault-client/savedKeys";
import { ACCOUNT_REVEAL_KEY, readReveal, useAccountReveal } from "./accountReveal";
import { useCheckedIp } from "./checkedIp";
import { DirectKeysHeadActions, DirectKeysPanel } from "./DirectKeysPanel";

const enabled = vi.hoisted(() => ({ value: true }));
const savedKeys = vi.hoisted(() => ({ value: "none" as SavedKeys["state"] }));
vi.mock("../../vault-client/savedKeys", () => ({ useSavedKeys: (): SavedKeys => ({ state: savedKeys.value, rechecking: false, recheck: () => {} }) }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const D = "D".repeat(43);
const E = "E".repeat(43);
const F = "F".repeat(43);
const G = "G".repeat(43);
const state = () => useKeyPresenceStore.getState();

const calls: string[] = [];
let ipAnswer: string | null = "203.0.113.7";
const controls: DirectControls = {
  takeover: (id) => void calls.push(`takeover:${id}`),
  keepOff: (id) => void calls.push(`keepOff:${id}`),
  resume: (id) => void calls.push(`resume:${id}`),
  retry: (id) => void calls.push(`retry:${id}`),
  reconnect: () => void calls.push("reconnect"),
  checkIp: async () => {
    calls.push("checkIp");
    return ipAnswer;
  },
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
  ipAnswer = "203.0.113.7";
  installDirectControls(controls);
  useAccountReveal.getState().setAll(false);
  useCheckedIp.getState().setIp(null);
  useSelectionStore.setState({ dialog: null });
  savedKeys.value = "none";
  seed();
});

const renderTab = () =>
  renderWithProviders(
    <>
      <DirectKeysHeadActions />
      <DirectKeysPanel />
    </>,
  );

const rowOf = (alias: string) => screen.getByText(alias).closest("[data-testid='direct-key-row']") as HTMLElement;
const stateOf = (alias: string) => within(rowOf(alias)).getByTestId("direct-key-state");
const accountOf = (alias: string) => within(rowOf(alias)).getByTestId("direct-key-account").textContent;
const seatTotal = () => screen.getByTestId("direct-seat-total").textContent;
const place = () => {
  const dialog = useSelectionStore.getState().dialog;
  return dialog?.kind === "system-settings" ? dialog.place : null;
};
const detailPlace = (detail: unknown) => ({ at: "detail", detail });

test("증권사별 묶음으로 계좌를 나누고 키움 제목 옆에 실시간 종목 수를 보이며 계좌 줄에 큰 숫자·점선·리트레이딩 중계가 없다", () => {
  const { container } = renderTab();
  expect(screen.getAllByTestId("direct-key-row")).toHaveLength(5);
  expect(screen.getByRole("heading", { name: "키움증권", level: 3 })).toBeTruthy();
  expect(screen.queryByTestId("broker-group-kis")).toBeNull();
  expect(screen.queryByTestId("broker-group-toss")).toBeNull();
  expect(container.querySelector(".bk-num")).toBeNull();
  expect(container.querySelector(".bk-line")).toBeNull();
  expect(container.textContent).not.toContain("리트레이딩 중계");

  expect(stateOf("주계좌").textContent).toBe("연결됨");
  expect(stateOf("주계좌").dataset.tone).toBe("ok");
  expect(rowOf("주계좌").dataset.link).toBe("direct");
  expect(within(rowOf("주계좌")).queryByRole("button", { name: /연결됨/ })).toBeNull();
  expect(seatTotal()).toBe("실시간 198종목");
  expect(document.querySelector("iframe")).toBeNull();

  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "ready" } }));
  expect(seatTotal()).toBe("실시간 396종목");
});

test("끊긴 줄은 이유 글과 톤을 보이고 연결 중 외의 문제는 누르는 고침 버튼이다", () => {
  renderTab();
  for (const [alias, reason, tone] of [
    ["받는중", "연결 중", "muted"],
    ["다른곳", "다른 곳에서 쓰는 중", "muted"],
    ["거절", "키 확인 필요", "bad"],
    ["끔", "쓰지 않음", "muted"],
  ] as const) {
    expect(stateOf(alias).textContent, alias).toBe(reason);
    expect(stateOf(alias).dataset.tone, alias).toBe(tone);
    expect(rowOf(alias).dataset.link, alias).toBe("relay");
  }
  expect(within(rowOf("받는중")).queryByRole("button", { name: /연결 중/ })).toBeNull();
  act(() => state().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_lost", sinceMs: 5 } }));
  expect(stateOf("받는중").textContent).toBe("다시 연결 필요");
  expect(stateOf("받는중").dataset.tone).toBe("bad");
});

test("여러 증권사 계좌가 있으면 증권사마다 묶음이 나뉘고 IP 등록 단추가 각 증권사의 IP·등록 위치·포털을 펼친다", async () => {
  act(() =>
    state().receiveKeys(
      [
        { id: A, broker: "kiwoom", alias: "주계좌" },
        { id: B, broker: "kiwoom", alias: "보조계좌" },
      ],
      [
        { id: F, broker: "kis", brokerAccount: "50000001-01", alias: "한투 1" },
        { id: G, broker: "toss", brokerAccount: null, alias: "토스 1" },
      ],
    ),
  );
  renderTab();

  const kiwoomGroup = screen.getByTestId("broker-group-kiwoom");
  const kisGroup = screen.getByTestId("broker-group-kis");
  const tossGroup = screen.getByTestId("broker-group-toss");

  expect(within(kiwoomGroup).getByRole("heading", { name: "키움증권", level: 3 })).toBeTruthy();
  expect(within(kisGroup).getByRole("heading", { name: "한국투자증권", level: 3 })).toBeTruthy();
  expect(within(tossGroup).getByRole("heading", { name: "토스증권", level: 3 })).toBeTruthy();
  expect(within(kiwoomGroup).getAllByTestId("direct-key-row")).toHaveLength(2);
  expect(within(kisGroup).getAllByTestId("direct-key-row")).toHaveLength(1);
  expect(within(tossGroup).getAllByTestId("direct-key-row")).toHaveLength(1);
  expect(within(kisGroup).getByText("주문은 앱에서")).toBeTruthy();
  expect(within(tossGroup).getByText("주문은 앱에서")).toBeTruthy();
  expect(stateOf("한투 1").textContent).toBe("앱에서 연결");
  expect(stateOf("토스 1").textContent).toBe("앱에서 연결");

  expect(screen.queryByTestId("broker-ip-panel-kiwoom")).toBeNull();
  expect(calls).toEqual([]);

  const kisToggle = within(kisGroup).getByRole("button", { name: "IP 등록" });
  expect(kisToggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(kisToggle);
  expect(kisToggle.getAttribute("aria-expanded")).toBe("true");

  const kisIp = within(kisGroup).getByTestId("broker-ip-panel-kis");
  expect(within(kisIp).getByTestId("ip-value").textContent).toBe("확인 전");
  expect(within(kisIp).getByText(/외부 확인 서비스를 부릅니다/)).toBeTruthy();
  expect(within(kisIp).getByText(BROKER_GUIDE.kis.ipRegistrationPath)).toBeTruthy();
  expect(within(kisIp).getByText(/IP 등록이 꼭 필요한지는 확인되지 않았습니다/)).toBeTruthy();
  expect(within(kisIp).getByRole("link", { name: "한국투자 포털 열기" }).getAttribute("href")).toBe(BROKER_GUIDE.kis.portalUrl);
  expect(calls).toEqual([]);

  fireEvent.click(within(kisIp).getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(within(kisIp).getByTestId("ip-value").textContent).toBe("203.0.113.7"));
  expect(calls).toEqual(["checkIp"]);
  expect(within(kisIp).getByRole("button", { name: "복사" })).toBeTruthy();
  expect(within(kisIp).getByRole("button", { name: "다시 확인" })).toBeTruthy();

  fireEvent.click(within(tossGroup).getByRole("button", { name: "IP 등록" }));
  expect(screen.queryByTestId("broker-ip-panel-kis")).toBeNull();
  const tossIp = within(tossGroup).getByTestId("broker-ip-panel-toss");
  expect(within(tossIp).getByTestId("ip-value").textContent).toBe("203.0.113.7");
  expect(within(tossIp).getByText(BROKER_GUIDE.toss.ipRegistrationPath)).toBeTruthy();
  expect(within(tossIp).getByRole("link", { name: "토스 포털 열기" }).getAttribute("href")).toBe(BROKER_GUIDE.toss.portalUrl);
});

test("IP를 확인하지 못하면 중립 문구를 보인다", async () => {
  ipAnswer = null;
  renderTab();
  fireEvent.click(screen.getByRole("button", { name: "IP 등록" }));
  fireEvent.click(screen.getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("IP를 확인하지 못했습니다"));
});

test("키움이 IP를 거절하면 키움 묶음만 저절로 펼쳐지고 다시 연결 뒤 풀리면 접힌다", () => {
  act(() =>
    state().receiveKeys(
      [{ id: A, broker: "kiwoom", alias: "주계좌" }],
      [
        { id: F, broker: "kis", brokerAccount: "50000001-01", alias: "한투 1" },
        { id: G, broker: "toss", brokerAccount: null, alias: "토스 1" },
      ],
    ),
  );
  renderTab();

  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  expect(seatTotal()).toBe("실시간 멈춤");
  expect(screen.getByTestId("direct-seat-total").hasAttribute("data-off")).toBe(true);
  expect(stateOf("주계좌").textContent).toBe("IP 등록 필요");
  expect(stateOf("주계좌").dataset.tone).toBe("bad");

  const kiwoomGroup = screen.getByTestId("broker-group-kiwoom");
  expect(within(kiwoomGroup).queryByRole("button", { name: "IP 등록" })).toBeNull();
  expect(within(kiwoomGroup).getByTestId("direct-ip-card").textContent).toBe("키움이 이 PC의 IP를 거절했습니다. 등록한 뒤 다시 연결하세요");
  expect(within(kiwoomGroup).getByRole("link", { name: "키움 포털 열기" }).getAttribute("href")).toBe(BROKER_GUIDE.kiwoom.portalUrl);
  expect(screen.queryByTestId("broker-ip-panel-kis")).toBeNull();
  expect(screen.queryByTestId("broker-ip-panel-toss")).toBeNull();

  fireEvent.click(within(kiwoomGroup).getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual(["reconnect"]);

  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "running" } }));
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
  expect(screen.queryByTestId("broker-ip-panel-kiwoom")).toBeNull();
  expect(within(kiwoomGroup).getByRole("button", { name: "IP 등록" })).toBeTruthy();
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

test("IP가 막힌 줄의 IP 등록 필요를 누르면 펼쳐진 키움 IP 칸으로 초점을 옮긴다", () => {
  renderTab();
  act(() => state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } }));
  fireEvent.click(screen.getByRole("button", { name: "주계좌 IP 등록 필요" }));
  const ipPanel = screen.getByTestId("broker-ip-panel-kiwoom");
  expect(ipPanel.contains(document.activeElement)).toBe(true);
});

test("토스 키가 token_lost로 막히면 다른 곳에서 토스에 연결함을 보이고 누르면 다시 연결을 호출한다", () => {
  renderTab();
  const TOSS_ID = "T".repeat(43);
  act(() => {
    state().receiveKeys([{ id: TOSS_ID, broker: "toss", alias: "토스 계좌" }]);
    state().setOwner(TOSS_ID, "owned");
    state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "ready" } });
  });
  expect(stateOf("토스 계좌").textContent).toBe("연결됨");

  act(() => state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "blocked", reason: "token_lost", sinceMs: 9 } }));
  const retryButton = screen.getByRole("button", { name: "토스 계좌 다른 곳에서 토스에 연결함" });
  expect(retryButton.textContent).toBe("다른 곳에서 토스에 연결함");
  fireEvent.click(retryButton);
  expect(calls).toEqual([`retry:${TOSS_ID}`]);
});

test("토스가 IP를 거절하면 토스 묶음만 펼쳐지고 다시 연결은 토스 키만 재시도하며 회복되면 접힌다", () => {
  const TOSS_ID = "T".repeat(43);
  act(() => {
    state().receiveKeys([
      { id: A, broker: "kiwoom", alias: "주계좌" },
      { id: TOSS_ID, broker: "toss", alias: "토스 계좌" },
    ]);
    state().setOwner(A, "owned");
    state().setOwner(TOSS_ID, "owned");
    state().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
    state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "blocked", reason: "ip_blocked", sinceMs: 11 } });
  });
  renderTab();

  expect(stateOf("주계좌").textContent).toBe("연결됨");
  expect(screen.queryByTestId("broker-ip-panel-kiwoom")).toBeNull();
  expect(stateOf("토스 계좌").textContent).toBe("IP 등록 필요");
  expect(stateOf("토스 계좌").dataset.tone).toBe("bad");

  const tossGroup = screen.getByTestId("broker-group-toss");
  expect(within(tossGroup).queryByRole("button", { name: "IP 등록" })).toBeNull();
  const tossIp = within(tossGroup).getByTestId("broker-ip-panel-toss");
  expect(within(tossIp).getByTestId("direct-ip-card").textContent).toBe("토스가 이 PC의 IP를 거절했습니다. 등록한 뒤 다시 연결하세요");
  expect(within(tossIp).getByText(BROKER_GUIDE.toss.ipRegistrationPath)).toBeTruthy();
  expect(within(tossIp).getByRole("link", { name: "토스 포털 열기" }).getAttribute("href")).toBe(BROKER_GUIDE.toss.portalUrl);

  fireEvent.click(within(tossIp).getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual([`retry:${TOSS_ID}`]);

  act(() => state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "ready" } }));
  expect(stateOf("토스 계좌").textContent).toBe("연결됨");
  expect(screen.queryByTestId("broker-ip-panel-toss")).toBeNull();
  expect(within(tossGroup).getByRole("button", { name: "IP 등록" })).toBeTruthy();
});

test("토스 키가 token_rejected로 막히면 키 확인 필요를 보이고 IP 패널을 펼치지 않는다", () => {
  const TOSS_ID = "T".repeat(43);
  act(() => {
    state().receiveKeys([{ id: TOSS_ID, broker: "toss", alias: "토스 계좌" }]);
    state().setOwner(TOSS_ID, "owned");
    state().receiveEvent({ type: "key", key: TOSS_ID, view: { type: "blocked", reason: "token_rejected", sinceMs: 12 } });
  });
  renderTab();

  expect(stateOf("토스 계좌").textContent).toBe("키 확인 필요");
  expect(stateOf("토스 계좌").dataset.tone).toBe("bad");
  expect(screen.queryByTestId("broker-ip-panel-toss")).toBeNull();
});

test("키 스위치는 보이는 이름표와 함께 켜고 끄기 명령을 부른다", () => {
  renderTab();
  const activeSwitch = screen.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" });
  const offSwitch = screen.getByRole("switch", { name: "끔 이 기기에서 쓰기" });
  expect(activeSwitch.textContent).toBe("이 기기에서 쓰기");
  expect(activeSwitch.getAttribute("aria-checked")).toBe("true");
  expect(offSwitch.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(activeSwitch);
  fireEvent.click(offSwitch);
  expect(calls).toEqual([`keepOff:${A}`, `resume:${E}`]);
});

test("계좌 이름은 그 계좌의 상세를, 아래 줄은 다른 기기에서도 쓰기만 두고 이 PC의 IP 줄과 메뉴가 없다", () => {
  renderTab();
  fireEvent.click(within(rowOf("받는중")).getByRole("button", { name: /받는중/ }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: B }));
  const links = screen.getByTestId("direct-broker-links");
  expect(within(links).getAllByRole("button").map((btn) => btn.textContent)).toEqual([expect.stringContaining("다른 기기에서도 쓰기")]);
  expect(within(links).queryByRole("button", { name: /^이 PC의 IP/ })).toBeNull();
  fireEvent.click(within(links).getByRole("button", { name: /^다른 기기에서도 쓰기/ }));
  expect(place()).toEqual(detailPlace({ kind: "vault-sync" }));
  expect(screen.queryAllByRole("menu")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: /더 보기/ })).toBeNull();
  expect(within(rowOf("받는중")).getByRole("button", { name: "받는중 키 교체 · 삭제" })).toBeTruthy();
});

test("계좌번호는 처음에 가려지고 머리 단추가 모든 줄을 바꾸며 이 브라우저에만 남는다", () => {
  const api = stubFetch(() => undefined);
  renderTab();
  expect(accountOf("주계좌")).toBe("****-**56");
  expect(accountOf("받는중")).toBe("****-**54");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).toBeNull();
  const reveal = screen.getByRole("button", { name: "계좌번호 보이기" });
  expect(reveal.getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(reveal);
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(accountOf("받는중")).toBe("6098-7654");
  const hide = screen.getByRole("button", { name: "계좌번호 가리기" });
  expect(hide.getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(ACCOUNT_REVEAL_KEY)).not.toContain("5012345");

  act(() => useAccountReveal.getState().toggleRow(B));
  expect(accountOf("받는중")).toBe("****-**54");
  expect(accountOf("주계좌")).toBe("5012-3456");
  expect(screen.getByRole("button", { name: "계좌번호 보이기" }).getAttribute("aria-pressed")).toBe("false");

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

test("앱 전용 줄은 묶음 제목 옆에 주문은 앱에서를, 줄에는 앱에서 연결을 보이고 스위치를 만들지 않는다", () => {
  act(() => state().receiveKeys([], [{ id: A, broker: "kis", brokerAccount: "12345678-01", alias: "보조" }]));
  renderTab();
  const group = screen.getByTestId("broker-group-kis");
  expect(within(group).getByText("주문은 앱에서")).toBeTruthy();
  const row = rowOf("보조");
  expect(row.dataset.link).toBe("app_only");
  expect(row.querySelector(".bk-line")).toBeNull();
  expect(stateOf("보조").textContent).toBe("앱에서 연결");
  expect(accountOf("보조")).toBe("****-**78");
  expect(screen.queryByRole("switch", { name: "보조 이 기기에서 쓰기" })).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: /보조/ }));
  expect(place()).toEqual(detailPlace({ kind: "account", keyId: A }));
});

test("계좌가 없고 서버에 저장한 키도 없으면 증권사를 바로 고르게 하고 고른 증권사로 계좌 연결 상세를 연다", () => {
  act(() => state().receiveKeys([]));
  renderTab();
  expect(screen.queryByTestId("direct-seat-total")).toBeNull();
  expect(screen.getByText("연결할 증권사를 고르세요")).toBeTruthy();
  expect(screen.getByText("계좌를 연결하면 실시간 시세를 받고 주문할 수 있습니다")).toBeTruthy();
  expect(screen.getByText(/저장하면 여기서 불러올 수 있습니다/)).toBeTruthy();
  expect(screen.queryByTestId("saved-keys")).toBeNull();
  expect(screen.queryByTestId("direct-broker-links")).toBeNull();
  expect(screen.queryByRole("button", { name: "계좌번호 보이기" })).toBeNull();
  const brokers = within(screen.getByRole("group", { name: "증권사" })).getAllByRole("button");
  expect(brokers.map((button) => button.querySelector("b")?.textContent)).toEqual(["키움증권", "한국투자증권", "토스증권"]);
  fireEvent.click(brokers[2]!);
  expect(place()).toEqual(detailPlace({ kind: "account-add", broker: "toss" }));
});

test("계좌가 없고 서버에 저장한 키가 있으면 불러오기를 맨 위에 두고 누르면 키 불러오기 상세를 연다", () => {
  savedKeys.value = "saved";
  act(() => state().receiveKeys([]));
  renderTab();
  expect(screen.getByText("새 계좌 연결")).toBeTruthy();
  expect(screen.queryByText(/저장하면 여기서 불러올 수 있습니다/)).toBeNull();
  fireEvent.click(within(screen.getByTestId("saved-keys")).getByRole("button", { name: "불러오기" }));
  expect(place()).toEqual(detailPlace({ kind: "key-restore" }));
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
  expect(screen.getByText("연결할 증권사를 고르세요")).toBeTruthy();
  unmount();
});

test("이전 버전 탭이 연결을 쥐고 있으면 다시 시도하는 동안에도 그 탭을 새로고침하라고 안내한다", () => {
  act(() => {
    state().setEngineHeldByOldTab(true);
    state().setEngine("unavailable");
  });
  const { unmount } = renderTab();
  for (const engine of ["starting", "unavailable"] as const) {
    act(() => state().setEngine(engine));
    expect(screen.getByText(/이전 버전으로 열린 다른 탭이 연결을 쓰고 있습니다/)).toBeTruthy();
    expect(screen.queryByText(/시작하지 못했습니다/)).toBeNull();
    expect(screen.queryByText("연결할 증권사를 고르세요")).toBeNull();
  }
  act(() => state().setEngineHeldByOldTab(false));
  unmount();
});

test("meta가 꺼져 있으면 아무것도 그리지 않고, 증권사 제목·계좌 줄 말고는 낱말 규칙을 지킨다", () => {
  const { container, unmount } = renderTab();
  const texts = [...container.querySelectorAll("*")]
    .filter((node) => node.children.length === 0 && !node.closest("[data-testid='direct-key-row']") && node.tagName !== "H3")
    .map((node) => node.textContent ?? "");
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  unmount();
  enabled.value = false;
  expect(renderTab().container.textContent).toBe("");
});

test("실시간 시세에 오늘 가장 늦은 호가와 다시 연결한 횟수를 보인다", () => {
  localStorage.removeItem(QUOTE_LATE_KEY);
  localStorage.removeItem(RECONNECTS_KEY);
  const empty = renderTab();
  expect(screen.getByTestId("quote-late-today").textContent).toBe("5초 이상 늦은 적 없음");
  expect(screen.getByTestId("reconnects-today").textContent).toBe("없음");
  empty.unmount();

  const nowMs = Date.now();
  const clock = formatKstClock(Math.floor(nowMs / 60_000) * 60);
  keepLateMinute(nowMs, 12);
  keepReconnect(nowMs);
  renderTab();
  expect(screen.getByTestId("quote-late-today").textContent).toBe(`${clock} · 최대 12초 늦음`);
  expect(screen.getByTestId("reconnects-today").textContent).toBe(`1번 · 마지막 ${clock}`);
  localStorage.removeItem(QUOTE_LATE_KEY);
  localStorage.removeItem(RECONNECTS_KEY);
});
