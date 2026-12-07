// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  AccumulateAppBridge,
  installAccumulateBridge,
  useAccumulateWorkerStore,
} from "../../accumulate-engine/appBridge";
import type { AccumulateRunRecord } from "../../api/generated/contract/AccumulateRunRecord";
import type { SignedAccumulateRule } from "../../api/generated/contract/SignedAccumulateRule";
import { findForbiddenPublicCopy } from "../../lib/publicCopy";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccumulatePage } from "./AccumulatePage";
import { DESKTOP_ACCUMULATE_HELP_TEXT } from "./PublicAccumulatePage";
import { sameBrokerAccount } from "../../vault/brokerKeys";

const STORED_RULE: SignedAccumulateRule = {
  rule: {
    id: "rule-0001",
    target: { broker: "kiwoom", brokerAccount: "1234567890" },
    symbol: "005930",
    basis: { kind: "amount", won: 100_000 },
    cycle: { kind: "daily" },
    atMinute: 9 * 60 + 30,
    orderKind: "limit_current",
    priceCapWon: 80_000,
    expiresAtMs: Date.parse("2027-03-01T00:00:00+09:00"),
  },
  deviceKey: "A".repeat(43),
  signedAtMs: Date.parse("2027-01-17T10:00:00+09:00"),
  signature: "A".repeat(86),
};

const RUN_RECORD: AccumulateRunRecord = {
  ruleId: "rule-0001",
  runDate: "20270118",
  atMs: Date.parse("2027-01-18T09:30:00+09:00"),
  reply: { type: "skipped", reason: "order_switch_off" },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderDesktopPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { invoke: vi.fn() }, configurable: true });
  useServerModeStore.setState({ kind: "public", marketClosedToday: false });
  useSelectionStore.setState({ dialog: null, toast: null });
  useKeyPresenceStore.setState({ engine: "ready", keys: [], listings: [], appOnlyAccounts: [] });
  useAccumulateWorkerStore.getState().reset();
});

afterEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installAccumulateBridge(null);
  useAccumulateWorkerStore.getState().reset();
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("앱 안 모으기 페이지는 임대 호출 없이 실행 안내·워커 상태·다음 실행일을 보이고 일시정지를 전달한다", async () => {
  const calls: string[] = [];
  const bridge = new AccumulateAppBridge({ request: () => 1, subscribe: () => () => undefined });
  const setPausedSpy = vi.spyOn(bridge, "setPaused");
  const refreshSpy = vi.spyOn(bridge, "refreshRules").mockResolvedValue(undefined);
  installAccumulateBridge(bridge);

  useAccumulateWorkerStore.getState().setSnapshot({
    active: true,
    paused: false,
    dailyLimitWon: 1_000_000,
    ruleCount: 1,
    todaySpentWon: 142_000,
    nextWakeMs: Date.parse("2027-01-19T09:30:00+09:00"),
    nextRuns: [{ ruleId: "rule-0001", nextRunDate: "20270119" }],
    pendingCount: 0,
  });
  useAccumulateWorkerStore.getState().noteRun(RUN_RECORD, "vi_active");

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/v1/documents/accumulate_rules") {
      return jsonResponse([{ kind: "accumulate_rules", id: "rule-0001", version: 1, deleted: false, body: STORED_RULE, updatedAtMs: 1 }]);
    }
    if (url.pathname === "/v1/accumulate/runs") {
      return jsonResponse([RUN_RECORD]);
    }
    if (url.pathname === "/v1/documents/accumulate_rules/rule-0001" && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return jsonResponse({});
  });

  renderDesktopPage();

  const statusSection = await screen.findByTestId("desktop-accumulate-status");
  expect(statusSection.textContent).toContain(DESKTOP_ACCUMULATE_HELP_TEXT);
  expect(statusSection.textContent).toContain("실행 대기 중");
  expect(statusSection.textContent).toContain("142,000원");
  expect(findForbiddenPublicCopy(statusSection.textContent ?? "")).toBeNull();
  expect(screen.queryByTestId("public-accumulate-lease")).toBeNull();

  await screen.findByText(/다음 실행 2027-01-19/);
  await screen.findByText(/VI 발동 중/);
  expect(calls.some((entry) => entry.includes("/v1/accumulate/lease"))).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "전체 일시정지" }));
  expect(setPausedSpy).toHaveBeenCalledWith(true);

  fireEvent.click(screen.getByRole("button", { name: "삭제" }));
  await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
});

test("F7: 한투 계좌는 하이픈 없는 10자리와 8자리-2자리가 같은 계좌로 비교된다", () => {
  expect(sameBrokerAccount("5001235601", "50012356-01")).toBe(true);
  expect(sameBrokerAccount("50012356-01", "5001235601")).toBe(true);
  expect(sameBrokerAccount("5001235601", "5001235602")).toBe(false);
});
