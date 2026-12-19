// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { symbolInfoQuery } from "../../api/queries";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import type { WatchQuote } from "../../stores/quoteBook";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { QuoteCells, quoteCellIds } from "../watch/QuoteCells";
import { RelayLimitChip } from "./RelayLimitChip";
import { RelayLimitNotice } from "./RelayLimitNotice";

const harnessState = vi.hoisted(() => ({
  keyless: true,
  directUsable: false,
  quotes: new Map<string, WatchQuote>(),
}));

vi.mock("./useKeylessRelay", () => ({ useKeylessRelay: () => harnessState.keyless }));
vi.mock("../../stores/keyPresence", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../stores/keyPresence")>();
  return { ...actual, useDirectUsable: () => harnessState.directUsable };
});
vi.mock("../../stores/watchQuote", () => ({
  useWatchQuote: (code: string): WatchQuote => harnessState.quotes.get(code) ?? { quote: undefined, limited: false, stale: false },
}));

resetDomAfterEach();

beforeEach(() => {
  stubFetch(() => undefined);
  harnessState.keyless = true;
  harnessState.directUsable = false;
  harnessState.quotes.clear();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useRelayLimitsStore.setState({ reasons: {} });
  useKeyPresenceStore.setState({ overflow: new Set() });
  useWizardStore.setState({ open: false });
});

afterEach(() => {
  vi.useRealTimers();
});

test("키 없는 사용자의 상태 줄 칩은 한도를 보이고 누르면 설명과 키 등록 단추를 연다", () => {
  renderWithProviders(<RelayLimitChip />);
  const chip = screen.getByTestId("relay-limit-chip");
  expect(chip.textContent).toBe("실시간 · 상위 종목 200까지 · 0.1초 묶음");
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
  fireEvent.click(chip);
  const explanation = screen.getByTestId("relay-limit-explanation");
  expect(explanation.textContent).toContain("거래대금 상위 약 760종목");
  expect(explanation.textContent).toContain("호가는 10단계까지");
  expect(explanation.textContent).toContain("처음 받은 값만 보여 줍니다");
  expect(explanation.textContent).toContain("증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다");
  fireEvent.click(screen.getByRole("button", { name: "키 등록" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
});

test("키 사용자에게는 제한 없는 종목에 칩·배지·창 머리 문구가 보이지 않는다", () => {
  harnessState.keyless = false;
  harnessState.directUsable = true;
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  renderWithProviders(
    <>
      <RelayLimitChip />
      <RelayLimitNotice code="005930" />
    </>,
  );
  expect(screen.queryByTestId("relay-limit-chip")).toBeNull();
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("창 머리 문구는 실시간 제한이 있을 때만 이유와 함께 보인다", () => {
  const view = renderWithProviders(<RelayLimitNotice code="005930" />);
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  view.rerender(<RelayLimitNotice code="005930" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
});

test("키 없는 사용자는 상태 줄 설명에서 실시간이 아닌 종목을 본다", async () => {
  stubFetch(({ pathname }) => (pathname === "/api/symbols/069500" ? { body: ETF_INFO } : undefined));
  useRelayLimitsStore.setState({ reasons: { "069500": "not_collected" } });
  renderWithProviders(<RelayLimitChip />);
  fireEvent.click(screen.getByTestId("relay-limit-chip"));
  await waitFor(() => expect(screen.getByTestId("limited-symbols").textContent).toBe("실시간이 아닌 종목 1개: KODEX 200"));
});

const ETF_INFO = { code: "069500", name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } as const;
const NXT_STOCK_INFO = { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } as const;

test("서버가 오늘을 휴장이라고 알린 날에는 NXT 종목이 거절을 받아도 안내 줄을 렌더하지 않는다", () => {
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(NXT_STOCK_INFO.code).queryKey, NXT_STOCK_INFO);
  useServerModeStore.setState({ kind: "public", marketClosedToday: true });
  useRelayLimitsStore.setState({ reasons: { [NXT_STOCK_INFO.code]: "not_collected" } });
  renderWithProviders(<RelayLimitNotice code={NXT_STOCK_INFO.code} />, { client });
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("장이 열린 날에는 NXT 종목에 거절 문구를 보이고 비NXT ETF는 정규장 마감 뒤 숨긴다", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-27T16:30:00+09:00"));
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(NXT_STOCK_INFO.code).queryKey, NXT_STOCK_INFO);
  client.setQueryData(symbolInfoQuery(ETF_INFO.code).queryKey, ETF_INFO);
  useServerModeStore.setState({ kind: "public", marketClosedToday: false });
  useRelayLimitsStore.setState({ reasons: { [NXT_STOCK_INFO.code]: "not_collected", [ETF_INFO.code]: "not_collected" } });
  renderWithProviders(
    <>
      <RelayLimitNotice code={NXT_STOCK_INFO.code} />
      <RelayLimitNotice code={ETF_INFO.code} />
    </>,
    { client },
  );
  const notices = screen.getAllByTestId("relay-limit-notice");
  expect(notices).toHaveLength(1);
  expect(notices[0]!.textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
});

test("실시간 자리를 받지 못한 관심종목 줄도 배지·점 없이 평소 가격 색으로 보인다", () => {
  harnessState.quotes.set("069500", {
    quote: { symbol: "069500", price: 35_400, change: 400, changeRate: 1.14, volume: 2_500_000, t: 1_795_000_000, source: "polled", venue: "combined" },
    limited: true,
    stale: true,
  });
  useRelayLimitsStore.setState({ reasons: { "069500": "not_collected" } });
  const { container } = renderWithProviders(<QuoteCells code="069500" columns={[]} withChange={false} ids={quoteCellIds("row-069500")} />);
  expect(container.textContent).toContain("35,400");
  expect(container.textContent).not.toContain("실시간");
  expect(container.querySelector(".bg-warning")).toBeNull();
  expect(container.querySelector('[data-cell="price"] > span')?.className).toBe("text-text");
});
