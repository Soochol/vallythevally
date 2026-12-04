// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import { screenerStatusQuery } from "../../api/screener";
import { EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ScreenerBadge, ScreenerPanel } from "./ScreenerPanel";

const SCREEN: Screen = {
  id: "high60",
  name: "60일 신고가",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", field: "close", n: 60, recentBars: 1 }],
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

const BASE_COPY_STATUS: ScreenerStatus = {
  lastDay: "2026-11-06",
  needDay: "2026-11-06",
  todayAvailable: false,
  fullHistory: { done: 10, total: 10 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
  writer: { state: "ready", at: 1_762_420_000 },
};

function stubApi(getStatus: () => ScreenerStatus, onRun?: () => Response) {
  const updateCalls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      if (url.pathname === "/api/screens") {
        return new Response(JSON.stringify({ revision: 1, screens: [SCREEN] }), { status: 200 });
      }
      if (url.pathname === "/api/screener/status") {
        return new Response(JSON.stringify(getStatus()), { status: 200 });
      }
      if (url.pathname === "/api/screener/update" || url.pathname === "/api/screener/update/cancel") {
        updateCalls.push(url.pathname);
        return new Response("{}", { status: 409 });
      }
      if ((url.pathname === "/api/screener/run" || url.pathname === "/api/screener/live") && onRun) {
        return onRun();
      }
      return new Response("{}", { status: 404 });
    }),
  );
  return updateCalls;
}

function mountPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ScreenerBadge id={null} />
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

test("사본 모드 ready 상태는 수집기 최신 표시를 보이고 전체 다시 받기 메뉴를 숨긴다", async () => {
  const updateCalls = stubApi(() => BASE_COPY_STATUS);
  const client = mountPanel();

  const band = await screen.findByLabelText("업데이트");
  expect(band.getAttribute("data-writer-state")).toBe("ready");
  expect(band.textContent).toContain("수집기 최신");
  expect(screen.queryByRole("button", { name: /^(업데이트|지금 업데이트|처음 받기|취소|다시 시도)$/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "스크리너 메뉴" }));
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  expect(screen.queryByRole("menuitem", { name: /전체 다시 받기/ })).toBeNull();
  expect(updateCalls).toEqual([]);
  client.clear();
});

test("사본 모드 updating·stale·failed·not_running 상태는 갱신·취소 단추 없이 데몬 상태를 보인다", async () => {
  const cases: readonly { state: "updating" | "stale" | "failed" | "not_running"; status: ScreenerStatus; expected: string }[] = [
    {
      state: "updating",
      status: { ...BASE_COPY_STATUS, lastDay: "2026-11-05", writer: { state: "updating", at: 1_762_420_000 } },
      expected: "수집기 데몬 업데이트 중",
    },
    {
      state: "stale",
      status: { ...BASE_COPY_STATUS, lastDay: "2026-11-05", writer: { state: "stale", at: 1_762_420_000 } },
      expected: "수집기 자료가 최신이 아닙니다",
    },
    {
      state: "failed",
      status: { ...BASE_COPY_STATUS, writer: { state: "failed", at: 1_762_420_000 } },
      expected: "수집기 데몬 업데이트가 멈췄습니다",
    },
    {
      state: "not_running",
      status: { ...BASE_COPY_STATUS, writer: { state: "not_running", at: 1_762_420_000 } },
      expected: "수집기 데몬이 응답하지 않습니다",
    },
  ];

  for (const item of cases) {
    const updateCalls = stubApi(() => item.status);
    const client = mountPanel();
    const band = await screen.findByLabelText("업데이트");
    expect(band.getAttribute("data-writer-state")).toBe(item.state);
    expect(band.textContent).toContain(item.expected);
    expect(screen.queryByRole("button", { name: /^(업데이트|지금 업데이트|처음 받기|취소|다시 시도)$/ })).toBeNull();
    if (item.state === "updating") {
      expect(screen.getByText("업데이트 중")).toBeTruthy();
    }
    expect(updateCalls).toEqual([]);
    client.clear();
    document.body.innerHTML = "";
  }
});

test("사본 모드에서 refetch_required 실패가 나와도 지금 업데이트 단추를 보이지 않는다", async () => {
  const updateCalls = stubApi(
    () => BASE_COPY_STATUS,
    () =>
      new Response(
        JSON.stringify({
          error: {
            code: "screener_not_ready",
            reason: "refetch_required",
            message: "수집기 데몬이 수정 이력을 확인해야 합니다",
            retryAt: null,
            manualActionRequired: false,
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
  );
  const client = mountPanel();
  const runBtn = await screen.findByRole("button", { name: "실행" });
  await waitFor(() => expect(runBtn.hasAttribute("disabled")).toBe(false));
  fireEvent.click(runBtn);

  await screen.findByText("확정 이력 확인이 필요합니다");
  expect(screen.queryByRole("button", { name: "지금 업데이트" })).toBeNull();
  expect(updateCalls).toEqual([]);
  client.clear();
});

test("screenerStatusQuery는 사본 모드 writer.state가 updating일 때 빠른 주기로 폴링한다", () => {
  const opts = screenerStatusQuery(1_000);
  const interval = opts.refetchInterval as (query: { state: { data: ScreenerStatus | undefined } }) => number;
  expect(interval({ state: { data: { ...BASE_COPY_STATUS, writer: { state: "updating", at: 1_762_420_000 } } } })).toBe(1_000);
  expect(interval({ state: { data: BASE_COPY_STATUS } })).toBeGreaterThan(1_000);
});
