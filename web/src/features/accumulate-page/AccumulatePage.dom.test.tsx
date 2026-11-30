// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccumulateOverview } from "../../api/generated/AccumulateOverview";
import type { AccumulateRule } from "../../api/generated/AccumulateRule";
import type { AccumulateRunsPage } from "../../api/generated/AccumulateRunsPage";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccumulatePage } from "./AccumulatePage";

const READY_ACCOUNT: OrdersAccount = {
  keyId: "k1",
  broker: "kiwoom",
  alias: "키움",
  market: true,
  state: "on",
  accountRef: "acc-kiwoom",
  accountTail: "12",
};

const SECOND_ACCOUNT: OrdersAccount = {
  keyId: "k2",
  broker: "kis",
  alias: "한투",
  market: false,
  state: "on",
  accountRef: "acc-kis",
  accountTail: "87",
};

const OFF_ACCOUNT: OrdersAccount = {
  keyId: "k3",
  broker: "kiwoom",
  alias: "키움",
  market: true,
  state: "off",
  accountRef: null,
  accountTail: "34",
};

const DRY_RULE: AccumulateRule = {
  id: "rule-1",
  code: "005930",
  symbolName: "삼성전자",
  accountRef: "acc-kiwoom",
  mode: "dry_run",
  basis: "amount",
  amountWon: 100_000,
  quantity: 1,
  carryEnabled: true,
  carryWon: 12_000,
  cycle: "weekly",
  weekdays: ["mon"],
  monthDay: null,
  atMinute: 545,
  orderKind: "market",
  priceCapWon: null,
  enabled: true,
  totalQuantity: 10,
  totalCostWon: 500_000,
  nextRunAt: Math.floor(Date.parse("2026-11-30T09:05:00+09:00") / 1000),
  createdAt: 1700000000,
  updatedAt: 1700000000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/accumulate"]}>
        <AccumulatePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "local" });
  useSelectionStore.setState({ dialog: null, toast: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("계좌가 하나면 새 규칙 대화상자에서 실행 계좌 선택 칸을 숨기고, 둘이면 보여 준다", async () => {
  const overviewOne: AccumulateOverview = {
    settings: { paused: false, dailyLimitWon: 1_000_000, updatedAt: 1700000000 },
    rules: [],
    accounts: [READY_ACCOUNT],
    todaySpentWon: 0,
    monthFilledWon: 0,
  };
  const emptyRuns: AccumulateRunsPage = { runs: [], nextBeforeId: null };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") return jsonResponse(overviewOne);
    if (url.pathname === "/api/accumulate/runs") return jsonResponse(emptyRuns);
    return jsonResponse([]);
  });

  const first = renderPage();
  await screen.findByText(/아직 모으기 규칙이 없습니다/);
  fireEvent.click(screen.getByRole("button", { name: "+ 새 규칙" }));
  expect(screen.queryByLabelText("실행 계좌")).toBeNull();
  first.unmount();

  const overviewTwo: AccumulateOverview = {
    ...overviewOne,
    accounts: [READY_ACCOUNT, SECOND_ACCOUNT],
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") return jsonResponse(overviewTwo);
    if (url.pathname === "/api/accumulate/runs") return jsonResponse(emptyRuns);
    return jsonResponse([]);
  });

  renderPage();
  await screen.findByText(/아직 모으기 규칙이 없습니다/);
  fireEvent.click(screen.getByRole("button", { name: "+ 새 규칙" }));
  expect(screen.getByLabelText("실행 계좌")).toBeTruthy();
});

test("주문 사용이 꺼진 계좌뿐이면 실주문 전환을 막고 시스템 설정으로 안내한다", async () => {
  const offRule: AccumulateRule = { ...DRY_RULE, accountRef: OFF_ACCOUNT.keyId };
  const overview: AccumulateOverview = {
    settings: { paused: false, dailyLimitWon: 1_000_000, updatedAt: 1700000000 },
    rules: [offRule],
    accounts: [OFF_ACCOUNT],
    todaySpentWon: 0,
    monthFilledWon: 0,
  };
  const emptyRuns: AccumulateRunsPage = { runs: [], nextBeforeId: null };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") return jsonResponse(overview);
    if (url.pathname === "/api/accumulate/runs") return jsonResponse(emptyRuns);
    return jsonResponse([]);
  });

  renderPage();
  await screen.findByText(/주문 사용이 켜진 계좌가 없어 실주문 전환이 막혀 있습니다/);

  fireEvent.click(screen.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" }));
  const confirmButton = screen.getByRole("button", { name: "실주문으로 전환" }) as HTMLButtonElement;
  expect(confirmButton.disabled).toBe(true);
  expect(screen.queryByRole("checkbox")).toBeNull();

  const settingsButtons = screen.getAllByRole("button", { name: "시스템 설정 열기" });
  fireEvent.click(settingsButtons.at(-1)!);
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", menu: "kiwoom" });
});

test("실주문 전환 확인은 체크 전까지 비활성이고, 확인하면 X-Vally-Order 헤더와 confirmLive를 보낸다", async () => {
  let mode: AccumulateRule["mode"] = "dry_run";
  const modeRequests: Array<{ body: unknown; header: string | null }> = [];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") {
      const overview: AccumulateOverview = {
        settings: { paused: false, dailyLimitWon: 1_000_000, updatedAt: 1700000000 },
        rules: [{ ...DRY_RULE, mode }],
        accounts: [READY_ACCOUNT],
        todaySpentWon: 0,
        monthFilledWon: 0,
      };
      return jsonResponse(overview);
    }
    if (url.pathname === "/api/accumulate/runs") return jsonResponse({ runs: [], nextBeforeId: null });
    if (url.pathname === "/api/quotes") return jsonResponse([{ symbol: "005930", price: 55_000, change: 500, changeRate: 0.92, volume: 1000, t: 1700000000, source: "polled" }]);
    if (url.pathname === "/api/accumulate/rules/rule-1/mode" && init?.method === "PUT") {
      const headers = new Headers(init.headers);
      const body = JSON.parse(String(init.body));
      modeRequests.push({ body, header: headers.get("X-Vally-Order") });
      mode = body.mode;
      return jsonResponse({ ...DRY_RULE, mode });
    }
    return jsonResponse({});
  });

  renderPage();
  await screen.findByText("+10.00%");

  fireEvent.click(screen.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" }));
  const okButton = screen.getByRole("button", { name: "실주문으로 전환" }) as HTMLButtonElement;
  expect(okButton.disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "모의로 유지" }));
  expect(modeRequests).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "삼성전자 실행 모드: 모의 실행" }));
  fireEvent.click(screen.getByRole("checkbox"));
  expect((screen.getByRole("button", { name: "실주문으로 전환" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "실주문으로 전환" }));

  await waitFor(() => expect(modeRequests).toHaveLength(1));
  expect(modeRequests[0]).toEqual({
    body: { mode: "live", confirmLive: true },
    header: "1",
  });
});

test("이미 실주문인 규칙을 수정할 때도 X-Vally-Order: 1 헤더를 보낸다", async () => {
  const liveRule: AccumulateRule = { ...DRY_RULE, mode: "live" };
  const updateRequests: Array<{ header: string | null; enabled: boolean }> = [];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") {
      const overview: AccumulateOverview = {
        settings: { paused: false, dailyLimitWon: 1_000_000, updatedAt: 1700000000 },
        rules: [liveRule],
        accounts: [READY_ACCOUNT],
        todaySpentWon: 0,
        monthFilledWon: 0,
      };
      return jsonResponse(overview);
    }
    if (url.pathname === "/api/accumulate/runs") return jsonResponse({ runs: [], nextBeforeId: null });
    if (url.pathname === "/api/quotes") return jsonResponse([{ symbol: "005930", price: 55_000, change: 500, changeRate: 0.92, volume: 1000, t: 1700000000, source: "polled" }]);
    if (url.pathname === "/api/accumulate/rules/rule-1" && init?.method === "PUT") {
      const headers = new Headers(init.headers);
      const body = JSON.parse(String(init.body));
      updateRequests.push({ header: headers.get("X-Vally-Order"), enabled: body.enabled });
      return jsonResponse({ ...liveRule, enabled: body.enabled });
    }
    return jsonResponse({});
  });

  renderPage();
  const toggle = await screen.findByRole("switch");
  fireEvent.click(toggle);

  await waitFor(() => expect(updateRequests).toHaveLength(1));
  expect(updateRequests[0]).toEqual({ header: "1", enabled: false });
});

test("주문 OFF 때 keyId로 저장된 규칙은 주문 ON 뒤 실주문 전환과 규칙 편집 시 canonical accountRef로 정규화된다", async () => {
  let currentRule: AccumulateRule = { ...DRY_RULE, accountRef: READY_ACCOUNT.keyId, mode: "dry_run" };
  const calls: Array<{ path: string; accountRef?: string; mode?: string }> = [];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    if (url.pathname === "/api/accumulate") {
      return jsonResponse({
        settings: { paused: false, dailyLimitWon: 1_000_000, updatedAt: 1700000000 },
        rules: [currentRule],
        accounts: [READY_ACCOUNT],
        todaySpentWon: 0,
        monthFilledWon: 0,
      } satisfies AccumulateOverview);
    }
    if (url.pathname === "/api/accumulate/runs") return jsonResponse({ runs: [], nextBeforeId: null });
    if (url.pathname === "/api/quotes") return jsonResponse([{ symbol: "005930", price: 55_000, change: 500, changeRate: 0.92, volume: 1000, t: 1700000000, source: "polled" }]);
    if (url.pathname === "/api/accumulate/rules/rule-1" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      calls.push({ path: url.pathname, accountRef: body.accountRef });
      currentRule = { ...currentRule, accountRef: body.accountRef };
      return jsonResponse(currentRule);
    }
    if (url.pathname === "/api/accumulate/rules/rule-1/mode" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      calls.push({ path: url.pathname, mode: body.mode });
      currentRule = { ...currentRule, mode: body.mode };
      return jsonResponse(currentRule);
    }
    return jsonResponse({});
  });

  const first = renderPage();
  const modeButton = await screen.findByRole("button", { name: "삼성전자 실행 모드: 모의 실행" });
  fireEvent.click(modeButton);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "실주문으로 전환" }));

  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls).toEqual([
    { path: "/api/accumulate/rules/rule-1", accountRef: READY_ACCOUNT.accountRef! },
    { path: "/api/accumulate/rules/rule-1/mode", mode: "live" },
  ]);
  first.unmount();

  currentRule = { ...DRY_RULE, accountRef: READY_ACCOUNT.keyId, mode: "dry_run" };
  calls.length = 0;

  renderPage();
  const editButton = await screen.findByRole("button", { name: "편집" });
  fireEvent.click(editButton);
  fireEvent.click(screen.getByRole("button", { name: "저장" }));

  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual({ path: "/api/accumulate/rules/rule-1", accountRef: READY_ACCOUNT.accountRef! });
});
