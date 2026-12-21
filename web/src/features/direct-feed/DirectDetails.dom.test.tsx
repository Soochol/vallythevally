// @vitest-environment happy-dom
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { VAULT_READY_TIMEOUT_MS } from "../../vault-client/vaultFrame";
import type { VaultReply } from "../../vault/protocol";
import { AccountAddDetail } from "./AccountAddDetail";
import { AccountDetail } from "./AccountDetail";
import { useAccountReveal } from "./accountReveal";
import { useCheckedIp } from "./checkedIp";
import { IpDetail } from "./IpDetail";
import { VaultSyncDetail } from "./VaultSyncDetail";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const VAULT = { url: "https://vault.tikk.test/vault.html", origin: "https://vault.tikk.test" };
const A = "A".repeat(43);
const B = "B".repeat(43);
const state = () => useKeyPresenceStore.getState();

const calls: string[] = [];
let ipAnswer: string | null = "203.0.113.7";
const controls: DirectControls = {
  takeover: () => undefined,
  keepOff: () => undefined,
  resume: () => undefined,
  retry: () => undefined,
  reconnect: () => void calls.push("reconnect"),
  checkIp: async () => {
    calls.push("checkIp");
    return ipAnswer;
  },
  clearKeys: async () => undefined,
};

const seats = (running: boolean) => ({ type: "seats" as const, subscribe: [], release: [], overflow: [], pool: running ? { type: "running" as const } : { type: "ip_registration_needed" as const, sinceMs: 5 } });

beforeEach(() => {
  enabled.value = true;
  calls.length = 0;
  ipAnswer = "203.0.113.7";
  installDirectControls(controls);
  useAccountReveal.getState().setAll(false);
  useCheckedIp.getState().setIp(null);
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }, { id: B, broker: "kiwoom", alias: "보조" }]);
  state().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
  state().receiveEvent({ type: "key_account", key: A, account: "5012345611" });
  state().setOwner(A, "owned");
});

const place = () => {
  const dialog = useSelectionStore.getState().dialog;
  return dialog?.kind === "system-settings" ? dialog.place : null;
};

function attachFakeVault(container: HTMLElement) {
  const sent: Array<{ type: string; id: number; [key: string]: unknown }> = [];
  const fakeWindow = { postMessage: (message: unknown) => void sent.push(message as { type: string; id: number }) };
  Object.defineProperty(container.querySelector("iframe")!, "contentWindow", { configurable: true, value: fakeWindow });
  const deliver = (reply: VaultReply) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: VAULT.origin, source: fakeWindow as unknown as Window, data: reply }));
    });
  return { sent, deliver };
}

const STATUS = { keys: 1, brokers: ["kiwoom" as const], connected: true };

test("계좌 연결은 세 단계 그림과 금고 칸 하나를 보이고 금고가 답하지 않으면 알린다", () => {
  vi.useFakeTimers();
  try {
    const detail = renderWithProviders(<AccountAddDetail vault={VAULT} />);
    const steps = within(within(detail.container).getByRole("list", { name: "연결 순서" })).getAllByRole("listitem").filter((item) => item.parentElement?.getAttribute("aria-label") === "연결 순서");
    expect(steps.map((step) => step.querySelector("b")?.textContent)).toEqual(["이 PC의 IP 확인", "포털에서 따라 하기", "아래에 붙여넣기"]);
    const kiwoom = within(detail.container).getByRole("group", { name: "키움" });
    expect(within(kiwoom).getByRole("link", { name: /포털 열기/ }).getAttribute("href")).toBe("https://openapi.kiwoom.com/mgmt/VOpenApiRegView");
    expect(within(kiwoom).getByRole("heading", { level: 4 }).textContent).toBe("로그인");
    const kis = within(detail.container).getByRole("group", { name: "한국투자" });
    expect(within(kis).getByRole("link", { name: "한국투자 포털 열기" }).getAttribute("href")).toBe("https://apiportal.koreainvestment.com");
    expect(detail.container.querySelectorAll("iframe")).toHaveLength(1);
    expect(within(detail.container).getByTitle("증권사 키 금고").getAttribute("src")).toBe(VAULT.url);
    act(() => {
      vi.advanceTimersByTime(VAULT_READY_TIMEOUT_MS + 1);
    });
    expect(within(detail.container).getByRole("alert").textContent).toContain("금고를 열지 못했습니다");
  } finally {
    vi.useRealTimers();
  }
});

test("계좌 연결의 IP 단계는 누르기 전에 외부 확인 안내를 보이고, 확인하면 값과 복사로 바뀐다", async () => {
  const detail = renderWithProviders(<AccountAddDetail vault={VAULT} />);
  expect(within(detail.container).getByText("외부 확인 서비스를 부릅니다")).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(within(detail.container).getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(within(detail.container).getByTestId("add-ip-value").textContent).toBe("203.0.113.7"));
  expect(calls).toEqual(["checkIp"]);
  expect(within(detail.container).queryByRole("button", { name: "IP 확인" })).toBeNull();
  expect(within(detail.container).getByRole("button", { name: "복사" })).toBeTruthy();
});

test("계좌 연결은 금고에 새 키 폼만 부탁하고, 저장되면 증권사 · 계좌로 돌아가 토스트로 알린다", () => {
  const detail = renderWithProviders(<AccountAddDetail vault={VAULT} />);
  const vault = attachFakeVault(detail.container);
  vault.deliver({ type: "ready", status: STATUS });
  expect(vault.sent.map(({ id: _id, ...command }) => command)).toEqual([{ type: "view", view: "add", theme: "dark" }]);
  vault.deliver({ type: "changed", reason: "key_saved", status: STATUS });
  expect(place()).toEqual({ at: "menu", menu: "kiwoom" });
  expect(useSelectionStore.getState().toasts.map((toast) => toast.text)).toEqual(["계좌를 연결했습니다"]);
});

test("계좌 상세는 큰 계좌번호와 보이기, 이 브라우저에서 쓰는 선과 스위치, 키 제목 아래 금고 칸 하나를 보인다", () => {
  const detail = renderWithProviders(<AccountDetail vault={VAULT} keyId={A} />);
  const view = within(detail.container);
  expect(view.getByTestId("direct-key-account").textContent).toBe("****-**56");
  fireEvent.click(view.getByRole("button", { name: "계좌번호 보이기" }));
  expect(view.getByTestId("direct-key-account").textContent).toBe("5012-3456");
  expect(view.getByRole("button", { name: "계좌번호 가리기" }).textContent).toBe("가리기");
  const row = view.getByTestId("direct-key-row");
  expect(row.textContent).toContain("이 브라우저");
  expect(row.textContent).toContain("키움 직접");
  expect(row.querySelector(".bk-line")!.hasAttribute("data-linked")).toBe(true);
  expect(view.getByRole("switch", { name: "주계좌 이 기기에서 쓰기" }).getAttribute("aria-checked")).toBe("true");
  expect(view.getByRole("heading", { name: "키", level: 3 })).toBeTruthy();
  expect(detail.container.querySelectorAll("iframe")).toHaveLength(1);
});

test("계좌 상세는 금고에 그 키 하나만 부탁하고, 바꾸거나 지우면 증권사 · 계좌로 돌아가 결과를 토스트로 알린다", () => {
  for (const [reason, toast] of [["key_saved", "키를 바꿨습니다"], ["key_removed", "키를 삭제했습니다"]] as const) {
    useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
    const detail = renderWithProviders(<AccountDetail vault={VAULT} keyId={A} />);
    const vault = attachFakeVault(detail.container);
    vault.deliver({ type: "ready", status: STATUS });
    expect(vault.sent.map(({ id: _id, ...command }) => command)).toEqual([{ type: "view", view: "key", key: A, theme: "dark" }]);
    vault.deliver({ type: "changed", reason, status: STATUS });
    expect(place()).toEqual({ at: "menu", menu: "kiwoom" });
    expect(useSelectionStore.getState().toasts.map((entry) => entry.text)).toEqual([toast]);
    detail.unmount();
  }
});

test("금고가 부탁한 화면을 그렸다고 답하기 전에는 금고 칸을 보이지 않는다", async () => {
  const view = renderWithProviders(<AccountDetail vault={VAULT} keyId={A} />);
  const vault = attachFakeVault(view.container);
  const iframe = view.container.querySelector("iframe")!;
  expect(iframe.classList.contains("invisible")).toBe(true);
  vault.deliver({ type: "ready", status: STATUS });
  expect(iframe.classList.contains("invisible")).toBe(true);
  vault.deliver({ type: "result", id: vault.sent.find((message) => message.type === "view")!.id, status: STATUS });
  await waitFor(() => expect(iframe.classList.contains("invisible")).toBe(false));
});

test("상세를 보는 동안 다른 탭이 키를 바꾸거나 지워도 화면을 닫거나 이 화면의 결과로 알리지 않는다", () => {
  for (const detail of [{ kind: "account-add" }, { kind: "account", keyId: A }] as const) {
    const opened = { at: "detail", detail } as const;
    useSelectionStore.setState({ dialog: { kind: "system-settings", place: opened }, toasts: [], toast: null });
    const view = renderWithProviders(detail.kind === "account" ? <AccountDetail vault={VAULT} keyId={A} /> : <AccountAddDetail vault={VAULT} />);
    const vault = attachFakeVault(view.container);
    vault.deliver({ type: "ready", status: STATUS });
    for (const reason of ["key_saved", "key_removed"] as const) vault.deliver({ type: "changed", reason, status: STATUS, elsewhere: true });
    expect(place()).toEqual(opened);
    expect(useSelectionStore.getState().toasts).toEqual([]);
    view.unmount();
  }
});

test("계좌 상세를 보는 동안 다른 곳에서 그 키가 사라지면 빈 화면 대신 증권사 · 계좌로 돌아간다", () => {
  renderWithProviders(<AccountDetail vault={VAULT} keyId={A} />);
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }]));
  expect(place()).toBeNull();
  act(() => state().receiveKeys([{ id: B, broker: "kiwoom", alias: "보조" }]));
  expect(place()).toEqual({ at: "menu", menu: "kiwoom" });
});

test("다른 기기에서도 쓰기 상세는 그림과 저장·불러오기 줄, 금고 칸 하나를 보인다", () => {
  const sync = renderWithProviders(<VaultSyncDetail vault={VAULT} />);
  const view = within(sync.container);
  expect(view.getByTestId("vault-sync")).toBeTruthy();
  expect(view.getByRole("button", { name: "서버에 저장" })).toBeTruthy();
  expect(view.getByRole("button", { name: "불러오기" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "초기화…" })).toBeNull();
  expect(sync.container.querySelectorAll("iframe")).toHaveLength(1);
});

test("IP 상세는 확인 전을 크게 보이고 외부 확인 안내를 누르기 전에 보이며, 확인하면 값과 복사가 된다", async () => {
  const detail = renderWithProviders(<IpDetail />);
  const view = within(detail.container);
  expect(view.getByTestId("ip-value").textContent).toBe("확인 전");
  expect(view.getByText(/외부 확인 서비스를 부릅니다/)).toBeTruthy();
  expect(calls).toEqual([]);
  expect(view.getByRole("link", { name: "키움 포털 열기" }).getAttribute("target")).toBe("_blank");
  expect(view.queryByRole("button", { name: "다시 연결" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(view.getByTestId("ip-value").textContent).toBe("203.0.113.7"));
  expect(calls).toEqual(["checkIp"]);
  expect(useCheckedIp.getState().ip).toBe("203.0.113.7");
  expect(view.getByRole("button", { name: "복사" })).toBeTruthy();
});

test("IP 상세는 앱 전용 계좌까지 포함한 모든 보유 증권사의 포털 단추와 IP 등록 위치, 한국투자 안내를 보인다", () => {
  const C = "C".repeat(43);
  const D = "D".repeat(43);
  act(() =>
    state().receiveKeys(
      [{ id: A, broker: "kiwoom", alias: "주계좌" }],
      [
        { id: C, broker: "kis", brokerAccount: "50000001-01", alias: "한투 1" },
        { id: D, broker: "toss", brokerAccount: null, alias: "토스 1" },
      ],
    ),
  );
  const detail = renderWithProviders(<IpDetail />);
  const view = within(detail.container);

  const links = view.getAllByRole("link");
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["키움 포털 열기", BROKER_GUIDE.kiwoom.portalUrl],
    ["한국투자 포털 열기", BROKER_GUIDE.kis.portalUrl],
    ["토스 포털 열기", BROKER_GUIDE.toss.portalUrl],
  ]);

  const kiwoomRow = view.getByRole("link", { name: "키움 포털 열기" }).closest(".bk-row");
  const kisRow = view.getByRole("link", { name: "한국투자 포털 열기" }).closest(".bk-row");
  const tossRow = view.getByRole("link", { name: "토스 포털 열기" }).closest(".bk-row");

  expect(kiwoomRow?.textContent).toContain("계좌 App Key 관리 탭 > IP 등록현황");
  expect(kisRow?.textContent).toContain("앱키 발급 화면 > 허용 IP");
  expect(kisRow?.textContent).toContain("IP 등록이 꼭 필요한지는 확인되지 않았습니다");
  expect(tossRow?.textContent).toContain("설정 > Open API > 허용 IP 관리");
});

test("IP 상세는 보유 증권사가 하나뿐이어도 단추에 증권사 이름을 붙인다", () => {
  act(() => state().receiveKeys([{ id: A, broker: "kiwoom", alias: "주계좌" }], []));
  const kiwoomOnly = renderWithProviders(<IpDetail />);
  expect(within(kiwoomOnly.container).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["키움 포털 열기", BROKER_GUIDE.kiwoom.portalUrl],
  ]);
  kiwoomOnly.unmount();

  const D = "D".repeat(43);
  act(() => state().receiveKeys([], [{ id: D, broker: "toss", brokerAccount: null, alias: "토스 1" }]));
  const tossOnly = renderWithProviders(<IpDetail />);
  expect(within(tossOnly.container).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["토스 포털 열기", BROKER_GUIDE.toss.portalUrl],
  ]);
  expect(tossOnly.container.textContent).toContain("설정 > Open API > 허용 IP 관리");
});

test("IP를 확인하지 못하면 중립 문구를 보인다", async () => {
  ipAnswer = null;
  const detail = renderWithProviders(<IpDetail />);
  fireEvent.click(within(detail.container).getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(within(detail.container).getByRole("alert").textContent).toBe("IP를 확인하지 못했습니다"));
});

test("IP가 막히면 안내와 다시 연결이 나오고, 다시 연결은 엔진에 한 번 보내며 풀리면 증권사 · 계좌로 돌아간다", () => {
  const detail = renderWithProviders(<IpDetail />);
  const view = within(detail.container);
  expect(view.queryByTestId("direct-ip-card")).toBeNull();
  act(() => state().receiveEvent(seats(false)));
  expect(view.getByTestId("direct-ip-card").textContent).toContain("이 PC의 IP를 등록하면 모든 키에 적용됩니다");
  fireEvent.click(view.getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual(["reconnect"]);
  act(() => state().receiveEvent(seats(true)));
  expect(view.queryByTestId("direct-ip-card")).toBeNull();
  expect(view.queryByRole("button", { name: "다시 연결" })).toBeNull();
  expect(place()).toEqual({ at: "menu", menu: "kiwoom" });
});

test("meta가 꺼져 있으면 IP 안내 카드를 그리지 않는다", () => {
  enabled.value = false;
  act(() => state().receiveEvent(seats(false)));
  const detail = renderWithProviders(<IpDetail />);
  expect(within(detail.container).queryByTestId("direct-ip-card")).toBeNull();
});
