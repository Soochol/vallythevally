// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { SystemSettings } from "../../api/generated/SystemSettings";
import { EMPTY_REFETCH_STATUS } from "../../lib/screener";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { errorResponse, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ScreenerStorageSection } from "./ScreenerStorageSection";
import { SystemSettingsDialog } from "./SystemSettingsDialog";

const READY: ScreenerStatus = {
  lastDay: "2026-11-06",
  needDay: "2026-11-06",
  todayAvailable: false,
  fullHistory: { done: 10, total: 10 },
  unconfirmed: 0,
  update: null,
  refetch: EMPTY_REFETCH_STATUS,
};

const KIWOOM_LINK: KiwoomLinkStatus = {
  environment: "real",
  keySource: "file",
  appKeyTail: "1234",
  credentialId: "cred-1",
  state: "connected",
  problem: null,
  message: "키움에 연결되어 있습니다",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: 0,
  symbolCount: 100,
  registeredIp: null,
  atStart: "connects",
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

const SETTINGS: SystemSettings = {
  environment: "real",
  bind: "127.0.0.1:8080",
  logFilter: "info",
  kiwoomTarget: { kind: "kiwoom", host: "api.kiwoom.com" },
  screenerUpdateOnStart: false,
  dbPath: "/tmp/vally.sqlite",
  screenerDbPath: "/tmp/screener.sqlite",
  financialDbPath: "/tmp/financial.duckdb",
  hogaDataDir: null,
  sharedDataDir: null,
  tokenPath: "/tmp/token.json",
  keyPath: "/tmp/keys.json",
  lockPath: "/tmp/vally.lock",
  staticDir: "/tmp/dist",
  serverVersion: "0.1.0",
  accountServerUrl: null,
  accountStatePath: null,
};

resetDomAfterEach();

beforeEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useScreenerStore.setState({ runs: {}, storeVersion: 0, seen: null, autoRerunScreenId: null, autoRerunTarget: null });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useKiwoomLinkStore.getState().receivePush(KIWOOM_LINK);
  useKiwoomLinkStore.getState().receiveSourcePush(KIWOOM_SOURCE);
});

test("초기 조회 실패 후 다시 시도로 복구하고 정상 저장소 기준일·이력·불일치 정보를 표시한다", async () => {
  let failOnce = true;
  const status: ScreenerStatus = {
    ...READY,
    fullHistory: { done: 4, total: 10 },
    unconfirmed: 2,
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      persistentMismatchCount: 1,
      persistentMismatches: [
        { symbol: "110030", name: "가상분할", observedDay: "2026-11-06", basePrice: 100, storedClose: 200, attempts: 1, lastCheckedAt: 1_762_420_000 },
      ],
    },
  };
  stubFetch(({ pathname }) => {
    if (pathname === "/api/screener/status") {
      return failOnce ? errorResponse("저장소를 열지 못했습니다", { status: 500 }) : { body: status };
    }
    return { body: {} };
  });

  const { client } = renderWithProviders(<ScreenerStorageSection />);
  const section = screen.getByRole("region", { name: "KRX 일봉 저장소" });
  await waitFor(() => expect(within(section).getByRole("alert").textContent).toContain("저장소를 열지 못했습니다"));

  failOnce = false;
  fireEvent.click(within(section).getByRole("button", { name: "다시 시도" }));
  await waitFor(() => expect(section.textContent).toContain("KRX 일봉 · 11-06(금)까지"));
  expect(section.textContent).toContain("확정 일봉 20:00 뒤 적재");
  expect(section.textContent).not.toContain("당일 봉은 20:00 뒤에 받습니다");
  expect(section.textContent).toContain("과거 이력 4/10종목");
  expect(section.textContent).toContain("확인 안 됨 2종목 (불일치 지속 1종목)");
  expect(section.textContent).toContain("110030 가상분할");
  client.clear();
});

test("업데이트 시작·진행률·취소와 멈춘 오류 재시도를 처리한다", async () => {
  let current: ScreenerStatus = { ...READY, todayAvailable: true };
  const running: ScreenerStatus = {
    ...READY,
    update: { phase: "backfill", done: 3, total: 10, error: null, full: false, origin: "manual" },
  };
  const stopped: ScreenerStatus = {
    ...READY,
    update: {
      phase: "recent",
      done: 2,
      total: 10,
      error: { code: "kiwoom_unavailable", message: "키움에 닿지 못했습니다", reason: "kiwoom_unreachable", retryAt: null, manualActionRequired: false },
      full: false,
      origin: "manual",
    },
  };
  const api = stubFetch(({ method, pathname }) => {
    if (pathname === "/api/screener/status") return { body: current };
    if (pathname === "/api/screener/update" && method === "POST") {
      current = current.update?.error ? stopped : running;
      return { body: current };
    }
    if (pathname === "/api/screener/update/cancel" && method === "POST") {
      current = stopped;
      return { body: current };
    }
    return { body: {} };
  });

  const { client } = renderWithProviders(<ScreenerStorageSection />);
  const section = screen.getByRole("region", { name: "KRX 일봉 저장소" });
  await waitFor(() => expect(section.textContent).toContain("오늘 자료를 받을 수 있습니다"));

  fireEvent.click(within(section).getByRole("button", { name: "업데이트" }));
  await waitFor(() => expect(within(section).getByRole("progressbar")).toBeTruthy());
  expect(section.textContent).toContain("과거 이력 이어 받기");
  expect(section.textContent).toContain("30% · 3/10종목");
  expect(api.callsTo("POST", "/api/screener/update")[0]?.json()).toEqual({ full: false });

  fireEvent.click(within(section).getByRole("button", { name: "취소" }));
  await waitFor(() => expect(within(section).getByRole("alert").textContent).toContain("업데이트가 멈췄습니다"));
  expect(within(section).getByRole("alert").textContent).toContain("키움에 닿지 못했습니다");
  expect(within(section).getByRole("button", { name: "다시 시도" })).toBeTruthy();
  client.clear();
});

test("연결 전·한투 단독·공개 모드에서는 업데이트 버튼을 비활성화하고 사유를 안내한다", async () => {
  stubFetch(({ pathname }) => (pathname === "/api/screener/status" ? { body: READY } : { body: {} }));

  useKiwoomLinkStore.getState().receivePush({ ...KIWOOM_LINK, state: "disconnected", message: "연결 안 함" });
  const { client } = renderWithProviders(<ScreenerStorageSection />);
  const section = screen.getByRole("region", { name: "KRX 일봉 저장소" });
  const offlineBtn = await within(section).findByRole<HTMLButtonElement>("button", { name: /^업데이트/ });
  expect(offlineBtn.disabled).toBe(true);
  expect(offlineBtn.textContent).toBe("연결 뒤");
  expect(section.textContent).toContain("증권사에 연결한 뒤에 업데이트할 수 있습니다");

  act(() => {
    useKiwoomLinkStore.getState().receivePush(KIWOOM_LINK);
    useKiwoomLinkStore.getState().receiveSourcePush(KIS_SOURCE);
  });
  const kisBtn = await within(section).findByRole<HTMLButtonElement>("button", { name: "업데이트" });
  await waitFor(() => expect(kisBtn.disabled).toBe(true));
  expect(kisBtn.title).toBe("다른 증권사 키가 있어야 갱신합니다");
  expect(section.textContent).toContain("다른 증권사 키가 있어야 갱신합니다");

  act(() => {
    useKiwoomLinkStore.getState().receiveSourcePush(KIWOOM_SOURCE);
    useServerModeStore.setState({ kind: "public" });
  });
  const publicBtn = await within(section).findByRole<HTMLButtonElement>("button", { name: "업데이트" });
  await waitFor(() => expect(publicBtn.disabled).toBe(true));
  expect(publicBtn.title).toBe("공용 서버에서는 운영자가 업데이트합니다");
  expect(section.textContent).toContain("공용 서버에서는 운영자가 업데이트합니다");
  client.clear();
});

test("시스템 설정 데이터 · 저장소 탭에 KRX 일봉 저장소와 읽기 전용 경로가 함께 표시된다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/api/screener/status") return { body: READY };
    if (pathname === "/api/system/settings") return { body: SETTINGS };
    if (pathname === "/api/system/kiwoom/keys") return { body: { keys: [] } };
    if (pathname === "/api/collector/status") return { status: 403, body: {} };
    return { body: {} };
  });
  useSelectionStore.setState({ dialog: { kind: "system-settings", menu: "data" } });

  const { client } = renderWithProviders(<SystemSettingsDialog />);
  const panel = screen.getByRole("tabpanel");
  await waitFor(() => expect(within(panel).getByRole("region", { name: "KRX 일봉 저장소" }).textContent).toContain("KRX 일봉 · 11-06(금)까지"));
  expect(within(panel).getByRole("region", { name: "데이터 저장소" }).textContent).toContain(SETTINGS.screenerDbPath);
  client.clear();
});
