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
import { NotRealtimeBadge } from "./NotRealtimeBadge";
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
      <NotRealtimeBadge code="005930" />
      <RelayLimitNotice code="005930" venue="krx" />
    </>,
  );
  expect(screen.queryByTestId("relay-limit-chip")).toBeNull();
  expect(screen.queryByTestId("not-realtime-badge")).toBeNull();
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("키 사용자의 멈춘 줄은 직결 자리를 넘친 종목만 실시간 자리 없음이고 나머지는 실시간 아님이다", () => {
  harnessState.keyless = false;
  harnessState.directUsable = true;
  useKeyPresenceStore.setState({ overflow: new Set(["000660"]) });
  useRelayLimitsStore.setState({ reasons: { "000660": "not_collected", "069500": "not_collected" } });
  for (const code of ["000660", "069500"]) harnessState.quotes.set(code, { quote: undefined, limited: true, stale: true });
  renderWithProviders(
    <>
      <NotRealtimeBadge code="000660" />
      <NotRealtimeBadge code="069500" />
    </>,
  );
  const [overflowed, reconnecting] = screen.getAllByTestId("not-realtime-badge");
  expect(overflowed!.textContent).toBe("실시간 자리 없음");
  expect(reconnecting!.textContent).toBe("실시간 아님");
  expect(reconnecting!.getAttribute("title")).toBe("실시간 아님 · 처음 받은 값만 보입니다");
  expect(reconnecting!.getAttribute("data-reason")).toBeNull();
});

test("키 사용자의 실시간 자리 없는 종목에는 실시간 자리 없음 배지가 보이고 data-reason은 비운다", () => {
  harnessState.keyless = false;
  harnessState.directUsable = true;
  useKeyPresenceStore.setState({ overflow: new Set(["000660"]) });
  useRelayLimitsStore.setState({ reasons: { "000660": "not_collected" } });
  harnessState.quotes.set("000660", { quote: undefined, limited: true, stale: true });
  renderWithProviders(
    <>
      <NotRealtimeBadge code="005930" />
      <NotRealtimeBadge code="000660" />
    </>,
  );
  const badges = screen.getAllByTestId("not-realtime-badge");
  expect(badges).toHaveLength(1);
  expect(badges[0]!.textContent).toBe("실시간 자리 없음");
  expect(badges[0]!.getAttribute("title")).toBe("실시간 자리 없음 · 처음 받은 값만 보입니다");
  expect(badges[0]!.getAttribute("data-reason")).toBeNull();
});

test("키 없는 사용자의 제한 종목 배지는 실시간 아님을 보인다", () => {
  useRelayLimitsStore.setState({ reasons: { "005930": "over_quota" } });
  harnessState.quotes.set("035420", { quote: undefined, limited: true, stale: true });
  renderWithProviders(
    <>
      <NotRealtimeBadge code="005930" />
      <NotRealtimeBadge code="000660" />
      <NotRealtimeBadge code="035420" />
    </>,
  );
  const badges = screen.getAllByTestId("not-realtime-badge");
  expect(badges).toHaveLength(2);
  expect(badges[0]!.textContent).toBe("실시간 아님");
  expect(badges[0]!.getAttribute("data-reason")).toBe("over_quota");
  expect(badges[1]!.textContent).toBe("실시간 아님");
  expect(badges[1]!.getAttribute("title")).toBe("실시간 아님 · 처음 받은 값만 보입니다");
});

test("로컬 모드에서는 제한 상태여도 공개 배지를 보이지 않는다", () => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  harnessState.quotes.set("005930", { quote: undefined, limited: true, stale: true });
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  renderWithProviders(<NotRealtimeBadge code="005930" />);
  expect(screen.queryByTestId("not-realtime-badge")).toBeNull();
});

test("창 머리 문구는 제한 이유를 우선하고, 제한이 없으면 거래소별 호가에만 통합 안내를 보인다", () => {
  const view = renderWithProviders(<RelayLimitNotice code="005930" venue="krx" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("통합 호가만 실시간입니다");
  view.rerender(<RelayLimitNotice code="005930" venue="combined" />);
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  view.rerender(<RelayLimitNotice code="005930" venue="krx" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
});

test("NotRealtimeBadge와 QuoteCells는 키 없음·키 있음 제한 판정과 문구가 항상 일치한다", () => {
  useRelayLimitsStore.setState({ reasons: { "005930": "over_quota" } });
  harnessState.quotes.set("005930", {
    quote: { symbol: "005930", price: 70_000, change: 1_000, changeRate: 1.45, volume: 100, t: 1_795_000_000, source: "polled", venue: "combined" },
    limited: false,
    stale: false,
  });
  const ids = quoteCellIds("row-005930", ["price"]);
  const view = renderWithProviders(
    <div>
      <NotRealtimeBadge code="005930" />
      <QuoteCells code="005930" columns={["price"]} ids={ids} />
    </div>,
  );
  expect(screen.getByTestId("not-realtime-badge").getAttribute("data-reason")).toBe("over_quota");
  expect(document.getElementById(ids.limited)?.textContent).toBe("실시간 아님");
  expect(document.querySelector('[title="실시간 아님"]')).not.toBeNull();

  harnessState.keyless = false;
  harnessState.directUsable = true;
  useKeyPresenceStore.setState({ overflow: new Set(["005930"]) });
  harnessState.quotes.set("005930", {
    quote: { symbol: "005930", price: 70_000, change: 1_000, changeRate: 1.45, volume: 100, t: 1_795_000_000, source: "polled", venue: "combined" },
    limited: true,
    stale: true,
  });
  view.rerender(
    <div>
      <NotRealtimeBadge code="005930" />
      <QuoteCells code="005930" columns={["price"]} ids={ids} />
    </div>,
  );
  expect(screen.getByTestId("not-realtime-badge").textContent).toContain("실시간 자리 없음");
  expect(screen.getByTestId("not-realtime-badge").getAttribute("data-reason")).toBeNull();
  expect(document.getElementById(ids.limited)?.textContent).toBe("실시간 자리 없음");
});

const ETF_INFO = { code: "069500", name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } as const;

test("실시간 자리 제한이 없는 행은 종목 정보를 요청하지 않고, 제한된 행만 요청한다", async () => {
  const requested: string[] = [];
  stubFetch(({ pathname }) => {
    requested.push(pathname);
    return { body: ETF_INFO };
  });
  harnessState.keyless = false;
  harnessState.quotes.set("069500", { quote: undefined, limited: true, stale: false });
  renderWithProviders(
    <>
      <NotRealtimeBadge code="005930" />
      <NotRealtimeBadge code="069500" />
    </>,
  );
  await waitFor(() => expect(requested).toContain("/api/symbols/069500"));
  expect(requested).not.toContain("/api/symbols/005930");
});

function renderEtfWatchRow(isoKst: string) {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(`${isoKst}+09:00`));
  harnessState.keyless = false;
  harnessState.directUsable = true;
  useServerModeStore.setState({ kind: "public", marketClosedToday: false });
  useRelayLimitsStore.setState({ reasons: { "069500": "not_collected" } });
  useKeyPresenceStore.setState({ overflow: new Set(["069500"]) });
  harnessState.quotes.set("069500", {
    quote: {
      symbol: "069500",
      price: 35_400,
      change: 400,
      changeRate: 1.14,
      volume: 2_500_000,
      t: Math.floor(Date.parse(`${isoKst}+09:00`) / 1000),
      source: "polled",
      venue: "combined",
    },
    limited: true,
    stale: true,
  });
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery("069500").queryKey, ETF_INFO);
  const ids = quoteCellIds("row-069500", ["price", "changeRate"]);
  renderWithProviders(
    <div>
      <NotRealtimeBadge code="069500" />
      <QuoteCells code="069500" columns={["price", "changeRate"]} ids={ids} />
    </div>,
    { client },
  );
  return { ids };
}

test("ETF는 정규장 중 실시간 자리가 없으면 배지·경고 점·흐린 가격 색을 보인다", () => {
  const { ids } = renderEtfWatchRow("2026-11-27T10:00:00");
  expect(screen.getByTestId("not-realtime-badge").textContent).toContain("실시간 자리 없음");
  expect(document.querySelector(".bg-warning")).not.toBeNull();
  const priceSpan = document.querySelector('[data-cell="price"] > span');
  expect(priceSpan?.className).toContain("text-text-2");
  expect(priceSpan?.className).not.toContain("text-text-price");
  expect(document.getElementById(ids.limited)?.textContent).toBe("실시간 자리 없음");
});

test.each(["2026-11-27T16:30:00", "2026-11-27T21:00:00"])(
  "ETF는 장 마감 뒤(%s) 실시간 자리 없음 배지·경고 점을 숨기고 평소 가격 색을 유지한다",
  (isoKst) => {
    const { ids } = renderEtfWatchRow(isoKst);
    expect(screen.queryByTestId("not-realtime-badge")).toBeNull();
    expect(document.querySelector(".bg-warning")).toBeNull();
    const priceSpan = document.querySelector('[data-cell="price"] > span');
    expect(priceSpan?.className).toContain("text-text-price");
    expect(priceSpan?.className).not.toContain("text-text-2");
    expect(document.getElementById(ids.limited)?.textContent).toBe("");
  },
);
