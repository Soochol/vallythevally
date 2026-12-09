// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import { EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ScreenerPanel } from "./ScreenerPanel";

const SCREEN: Screen = {
  id: "high60",
  name: "60일 신고가",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "close", n: 60, recentBars: 1 }],
};

const READY: ScreenerStatus = {
  lastDay: "2026-11-06",
  needDay: "2026-11-06",
  todayAvailable: false,
  fullHistory: { done: 10, total: 10 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};

const RESULT: ScreenerResult = {
  asOf: "2026-11-09",
  collectionStartedAt: 1_762_650_000,
  collectionCompletedAt: 1_762_650_002,
  missingSummary: 0,
  universe: 10,
  excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 1 },
  rows: [{ symbol: "300000", name: "가상전자", close: 50_000, changeRate: 2.5, matchedDate: "2026-11-09", latestBarDate: "2026-11-09", provisional: true }],
};

const KIS_SOURCE: MarketSourceStatus = {
  broker: "kis",
  keyId: "kis1",
  alias: "한투 1",
  state: "connected",
  problem: null,
  step: null,
  retryAt: null,
  features: [],
  feedBroker: { broker: "kis", rankingKinds: [], rankingChoices: [], overviewFeatures: [] },
};

const KIWOOM_SOURCE: MarketSourceStatus = {
  broker: "kiwoom",
  keyId: "k1",
  alias: "키움 1",
  state: "connected",
  problem: null,
  step: null,
  retryAt: null,
  features: [],
  feedBroker: { broker: "kiwoom", rankingKinds: [], rankingChoices: [], overviewFeatures: [] },
};

function apiError(reason: ApiErrorReason, message: string, manualActionRequired = false) {
  return new Response(
    JSON.stringify({ error: { code: "screener_not_ready", reason, message, retryAt: null, manualActionRequired } }),
    { status: 409, headers: { "content-type": "application/json" } },
  );
}

function mountPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ScreenerPanel id={null} />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "local" });
  useScreenerStore.setState({ runs: {}, storeVersion: 0, seen: null, autoRerunScreenId: null, autoRerunTarget: null });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useKiwoomLinkStore.getState().receiveSourcePush(KIWOOM_SOURCE);
});

resetDomAfterEach();

test("refetch_started 상태는 info role=status 안내와 자동 UpdateBand를 보이고 data_changed 접두사와 다시 시도 버튼을 숨긴다", async () => {
  let status: ScreenerStatus = READY;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      if (url.pathname === "/api/screener/status") return new Response(JSON.stringify(status), { status: 200 });
      if (url.pathname === "/api/screener/run" || url.pathname === "/api/screener/live") {
        status = {
          ...READY,
          update: { phase: "refetch", done: 0, total: 1, error: null, full: false, origin: "auto_refetch" },
          refetch: { ...EMPTY_REFETCH_STATUS, pendingCount: 1, pendingSample: ["300001"] },
        };
        return apiError("refetch_started", "수정 이력 확인이 필요한 종목(300001)을 감지해 확정 이력 업데이트를 자동으로 시작했습니다. 끝나면 다시 실행하세요");
      }
      return new Response("{}", { status: 404 });
    }),
  );

  const client = mountPanel();
  const runBtn = await screen.findByRole("button", { name: "실행" });
  await waitFor(() => expect(runBtn.hasAttribute("disabled")).toBe(false));
  fireEvent.click(runBtn);

  await waitFor(() => expect(screen.getByText("수정 이력 업데이트를 자동으로 시작했습니다")).toBeTruthy());
  await waitFor(() => expect(screen.getByText(/자동 · 수정 이력 다시 받기/)).toBeTruthy());
  expect(screen.queryByText(/수집 중 자료가 바뀌었습니다/)).toBeNull();
  expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(2);
  expect(runBtn.getAttribute("aria-label")).toBe("중지");
  client.clear();
});

test("refetch_in_progress 상태는 진행 중 안내를 보이고 다시 시도 버튼을 비활성화한다", async () => {
  const running: ScreenerStatus = {
    ...READY,
    update: { phase: "refetch", done: 1, total: 2, error: null, full: false, origin: "manual" },
    refetch: { ...EMPTY_REFETCH_STATUS, pendingCount: 2, pendingSample: ["300001", "300002"] },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      if (url.pathname === "/api/screener/status") return new Response(JSON.stringify(running), { status: 200 });
      if (url.pathname === "/api/screener/run") {
        return apiError("refetch_in_progress", "수정 이력을 확인하는 업데이트가 진행 중입니다(1/2종목). 끝나면 다시 실행하세요");
      }
      return new Response("{}", { status: 404 });
    }),
  );

  await useScreenerStore.getState().run(SCREEN);
  const client = mountPanel();

  await waitFor(() => expect(screen.getByText("수정 이력 업데이트가 진행 중입니다")).toBeTruthy());
  expect(screen.queryByText(/수집 중 자료가 바뀌었습니다/)).toBeNull();
  const retry = screen.getByRole("button", { name: "다시 시도" });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/수정 이력 다시 받기/)).toBeTruthy();
  client.clear();
});

test("불일치 지속 종목이 있어도 정상 결과를 표시하고 Amber 경고 스트립과 다시 확인 버튼을 노출한다", async () => {
  const mismatchStatus: ScreenerStatus = {
    ...READY,
    unconfirmed: 1,
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      persistentMismatchCount: 1,
      persistentMismatches: [
        { symbol: "300001", name: "가상분할", observedDay: "2026-11-09", basePrice: 50, storedClose: 100, attempts: 1, lastCheckedAt: 1_762_650_001 },
      ],
    },
  };
  let updateCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      if (url.pathname === "/api/screener/status") return new Response(JSON.stringify(mismatchStatus), { status: 200 });
      if (url.pathname === "/api/screener/run") return new Response(JSON.stringify(RESULT), { status: 200 });
      if (url.pathname === "/api/screener/live") {
        return new Response(JSON.stringify({ token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result: RESULT }), { status: 200 });
      }
      if (url.pathname === "/api/screener/update") {
        updateCalls += 1;
        return new Response(JSON.stringify(mismatchStatus), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }),
  );

  const client = mountPanel();
  const runBtn = await screen.findByRole("button", { name: "실행" });
  await waitFor(() => expect(runBtn.hasAttribute("disabled")).toBe(false));
  fireEvent.click(runBtn);

  await waitFor(() => expect(screen.getByText("가상전자")).toBeTruthy());
  expect(screen.queryByLabelText("KRX 일봉 저장소")).toBeNull();
  expect(screen.getByText(/수정 이력 불일치 지속 1종목 제외 \(300001 가상분할\)/)).toBeTruthy();
  const recheck = screen.getByRole("button", { name: "다시 확인" });
  expect(recheck.hasAttribute("disabled")).toBe(false);
  fireEvent.click(recheck);
  await waitFor(() => expect(updateCalls).toBe(1));
  client.clear();
});

test("수동 필요 상태(대량 감지 및 한투 단독)에서는 경고와 지금 업데이트 버튼을 제공하고 한투 단독에서는 비활성화한다", async () => {
  const pendingStatus: ScreenerStatus = {
    ...READY,
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      pendingCount: 25,
      pendingSample: ["300001", "300002"],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      if (url.pathname === "/api/screener/status") return new Response(JSON.stringify(pendingStatus), { status: 200 });
      if (url.pathname === "/api/screener/run") {
        return apiError("refetch_required", "기준가 차이가 큰 종목이 25종목으로 많아 자동 업데이트를 건너뛰었습니다. 위에서 업데이트를 실행하세요");
      }
      return new Response("{}", { status: 404 });
    }),
  );

  useKiwoomLinkStore.getState().receiveSourcePush(KIS_SOURCE);
  await useScreenerStore.getState().run(SCREEN);
  const client = mountPanel();

  await waitFor(() => expect(screen.getByText("수정 이력 확인이 필요합니다 (25종목)")).toBeTruthy());
  expect(screen.queryByText(/수집 중 자료가 바뀌었습니다/)).toBeNull();
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("확정 이력 확인이 필요합니다");
  const buttons = screen.getAllByRole("button", { name: "지금 업데이트" });
  expect(buttons.length).toBeGreaterThanOrEqual(2);
  for (const btn of buttons) {
    expect(btn.hasAttribute("disabled")).toBe(true);
    expect(btn.getAttribute("title")).toBe("다른 증권사 키가 있어야 갱신합니다");
  }
  client.clear();
});

test("refetch_started 직후 상태 폴링 전에 자동 재수집이 끝나도 멈추지 않고 자동 재실행해 결과를 표시한다", async () => {
  let runCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      if (url.pathname === "/api/screener/status") return new Response(JSON.stringify(READY), { status: 200 });
      if (url.pathname === "/api/screener/run" || url.pathname === "/api/screener/live") {
        runCalls += 1;
        if (runCalls === 1) {
          return apiError("refetch_started", "수정 이력 확인이 필요한 종목(300001)을 감지해 확정 이력 업데이트를 자동으로 시작했습니다. 끝나면 다시 실행하세요");
        }
        const payload = url.pathname === "/api/screener/live"
          ? { token: "0000000000000001.0000000000000001", cadence: "closed", nextCheckAt: null, result: RESULT }
          : RESULT;
        return new Response(JSON.stringify(payload), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }),
  );

  const client = mountPanel();
  const runBtn = await screen.findByRole("button", { name: "실행" });
  await waitFor(() => expect(runBtn.hasAttribute("disabled")).toBe(false));
  fireEvent.click(runBtn);

  await waitFor(() => expect(screen.getByText("가상전자")).toBeTruthy());
  expect(runCalls).toBe(2);
  expect(useScreenerStore.getState().autoRerunTarget).toBeNull();
  client.clear();
});
