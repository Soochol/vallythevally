// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CellStatus } from "../../chart/ChartController";
import type { ChartSource } from "../../api/savedSource";
import type { HubEvent, StreamRef } from "../../feed/protocol";
import { windowId } from "../../layout/kinds";
import { PHONE_LANDSCAPE_QUERY } from "../../lib/media";
import { liveDays } from "../../stores/daySummary";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { liveExpected } from "../../stores/liveExpected";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneLiveProvider, usePhoneShellStore } from "../phone-shell";
import PhoneStockScreen from "./screen";

vi.mock("./StockBookSection", () => ({ StockBookSection: () => null }));
vi.mock("./StockFlowSection", () => ({ StockFlowSection: () => null }));
vi.mock("./StockInfoSection", () => ({ StockInfoSection: () => null }));

vi.mock("./PhoneStockChart", () => ({
  PHONE_STOCK_CELL_ID: "phone-stock-chart",
  PhoneStockChart: ({ onStatus, onSource }: { onStatus: (status: CellStatus) => void; onSource?: (source: ChartSource | null) => void }) => {
    const [trades] = useState(() => (price: number, previous: number | null = 35_000, pastView = false) =>
      onStatus({ kind: "ready", latest: { t: 0, o: price, h: price, l: price, c: price, v: 1 }, prev: previous === null ? null : { t: 0, o: previous, h: previous, l: previous, c: previous, v: 1 }, isCurrent: false, olderError: null, olderLoading: false, historyEnd: null, pastView }));
    return (
      <>
        <button type="button" onClick={() => trades(35_400)}>마지막 체결</button>
        <button type="button" onClick={() => trades(35_650)}>첫 체결</button>
        <button type="button" onClick={() => trades(30_300, 30_000, true)}>과거 봉 도착</button>
        <button type="button" onClick={() => trades(30_300, null, true)}>앞 봉 없는 과거 봉 도착</button>
        <button type="button" onClick={() => onSource?.({ origin: "saved", saved: null, nextCheckAt: null })}>저장본 도착</button>
        <button type="button" onClick={() => onSource?.(null)}>저장본 해제</button>
      </>
    );
  },
}));

let CODE = "069500";
const at = (clock: string, date = "2026-11-27"): number => Date.parse(`${date}T${clock}+09:00`);

function hubDouble() {
  const open = new Set<{ ref: StreamRef; handler: (event: HubEvent) => void }>();
  return {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const entry = { ref, handler };
      open.add(entry);
      return () => void open.delete(entry);
    },
    expected: (atMs: number, price: number, previousClose = 35_000) => act(async () => {
      for (const { ref, handler } of [...open]) {
        if (ref.channel !== "expected") continue;
        handler({ type: "frame", stream: ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "expected", data: { atMs, price, previousClose } } } });
      }
      await vi.advanceTimersByTimeAsync(0);
    }),
    trade: (atMs: number, price: number, previousClose = 35_000) => act(async () => {
      for (const { ref, handler } of [...open]) {
        if (ref.channel !== "quote") continue;
        handler({ type: "frame", stream: ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 2, body: { channel: "quote", data: { atMs, price, previousClose, open: 0, high: 0, low: 0, volume: 2_600_000, tradedWon: 0 } } } });
      }
      await vi.advanceTimersByTimeAsync(0);
    }),
  };
}

const openTab = (name: string) => act(async () => {
  fireEvent.click(screen.getByRole("tab", { name }));
  await vi.advanceTimersByTimeAsync(0);
});

const press = (name: string) => act(async () => {
  fireEvent.click(screen.getByRole("button", { name }));
  await vi.advanceTimersByTimeAsync(0);
});

function StockUnderTest() {
  const [section, setSection] = useState("chart");
  return (
    <PhoneStockScreen
      active
      liveActive
      scrollRef={createRef<HTMLDivElement | null>()}
      symbol={CODE}
      section={section}
      stockContext={null}
      onOpenStock={vi.fn()}
      onSelectStockSymbol={vi.fn()}
      onOpenScreen={vi.fn()}
      onOpenFlow={vi.fn()}
      onSetSection={setSection}
      onBack={vi.fn()}
      onOpenSearch={vi.fn()}
    />
  );
}

async function openStock(quotedPreviousClose = 35_000) {
  const hub = hubDouble();
  liveExpected.route(hub);
  liveDays.route(hub);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["symbol", CODE], { code: CODE, name: "KODEX 200", market: "kospi", kind: "etf", nxtEnabled: true });
  for (const venue of ["combined", "nxt"]) {
    client.setQueryData(["day-summary", CODE, venue], { symbol: CODE, venue, price: 35_400, previousClose: quotedPreviousClose, open: 35_100, high: 35_500, low: 35_050, volume: 2_500_000, tradeValueWon: null, t: at("15:30:00", "2026-11-26") / 1000 });
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/?screen=stock&code=${CODE}&section=chart`]}>
        <PhoneLiveProvider active visible resumeCount={0}>
          <StockUnderTest />
        </PhoneLiveProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await press("마지막 체결");
  return hub;
}

const header = () => ({
  price: screen.getByTestId("phone-stock-price").textContent,
  change: screen.getByTestId("phone-stock-change").textContent,
  spoken: screen.queryByText("예상체결") !== null,
});

const TRADED = { price: "35,400", change: "▲ +1.14%+400", spoken: false };
const QUOTED = { price: "35,400", change: "▲ +2.02%+700", spoken: false };
const EXPECTED = { price: "35,700*", change: "▲ +2.00%+700", spoken: true };

beforeEach(() => {
  CODE = String(Number(CODE) + 1).padStart(6, "0");
  installDomShims();
  vi.useFakeTimers({ now: at("08:55:00") });
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  usePhoneShellStore.setState({ symbol: CODE, period: "D", lastStockQuote: null });
});

resetDomAfterEach();

afterEach(() => {
  liveExpected.route(null);
  liveDays.route(null);
  useJumpBadgeStore.setState({ byCell: {} });
  useUiStore.getState().setVenue("combined");
  vi.useRealTimers();
});

describe("휴대폰 종목 머리의 동시호가 예상체결가", () => {
  it("예상체결가와 등락률을 *와 함께 보이고 첫 체결에 체결가로 돌아온다", async () => {
    const hub = await openStock();
    expect(header()).toEqual(TRADED);

    await hub.expected(at("08:55:01"), 35_700);
    expect(header()).toEqual(EXPECTED);
    expect(screen.getByTitle("예상체결가").getAttribute("aria-hidden")).toBe("true");

    await hub.trade(at("09:00:20"), 35_650);
    await press("첫 체결");
    expect(header()).toEqual({ price: "35,650", change: "▲ +1.86%+650", spoken: false });
  });

  it("다른 화면에 넘기는 마지막 시세와 가격 알림선의 처음 값은 체결가다", async () => {
    const hub = await openStock();
    await hub.expected(at("08:55:01"), 35_700);
    expect(header()).toEqual(EXPECTED);
    expect(usePhoneShellStore.getState().lastStockQuote).toMatchObject({ symbol: CODE, price: 35_400 });
    expect(usePhoneShellStore.getState().lastStockQuote!.changeRate!.toFixed(2)).toBe("1.14");

    await press("더 보기");
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "가격 알림선" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "KODEX 200 기준 가격" }).value).toBe("35400");
  });

  it("앱 거래소가 NXT이면 머리는 체결가 그대로다", async () => {
    useUiStore.getState().setVenue("nxt");
    const hub = await openStock();
    await hub.expected(at("08:55:01"), 35_700);
    expect(header()).toEqual(TRADED);
  });

  it("가로 화면은 머리 없이 차트 도구 줄만 두고 호가 띠와 세로로를 그 줄에 둔다", async () => {
    const portrait = matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...portrait(query), matches: query === PHONE_LANDSCAPE_QUERY }));
    await openStock();
    expect(screen.queryByTestId("phone-stock-header")).toBeNull();
    const toolbar = screen.getByTestId("phone-chart-toolbar");
    expect(within(toolbar).getByRole("button", { name: "호가 띠" })).toBeTruthy();
    expect(within(toolbar).queryByRole("button", { name: "복기" })).toBeNull();
    await press("세로로");
    expect(screen.getByTestId("phone-stock-header")).toBeTruthy();
  });

  it.each(["수급", "정보", "호가"])("%s 탭에서 첫 체결 뒤 머리는 새 체결가와 전일 대비를 따라간다", async (tab) => {
    const hub = await openStock();
    await openTab(tab);
    await hub.expected(at("08:55:01"), 35_700, 35_400);
    expect(header()).toEqual({ price: "35,700*", change: "▲ +0.85%+300", spoken: true });

    await hub.trade(at("09:00:20"), 35_650, 35_400);
    expect(header()).toEqual({ price: "35,650", change: "▲ +0.71%+250", spoken: false });

    await hub.trade(at("09:00:30"), 35_800, 35_400);
    expect(header()).toEqual({ price: "35,800", change: "▲ +1.13%+400", spoken: false });
  });

  it.each([
    ["과거 보기", () => act(async () => useJumpBadgeStore.getState().setJumpBadge(windowId("phone-stock-chart"), { date: "20261101", viewingDate: null, receiving: false, returningToLive: false, unadjustedDays: [], compareHidden: false })), () => act(async () => useJumpBadgeStore.getState().setJumpBadge(windowId("phone-stock-chart"), null))],
    ["저장본", () => press("저장본 도착"), () => press("저장본 해제")],
  ])("차트가 %s이면 차트 탭 머리는 체결가이고 다른 탭은 예상체결가다", async (_, enter, leave) => {
    const hub = await openStock();
    await enter();
    await hub.expected(at("08:55:01"), 35_700);
    expect(header()).toEqual(TRADED);

    await openTab("수급");
    expect(header()).toEqual(EXPECTED);

    await openTab("차트");
    expect(header()).toEqual(TRADED);
    await leave();
    expect(header()).toEqual(EXPECTED);
  });

  it("정규장 중 VI의 예상체결가에는 머리가 체결가 그대로다", async () => {
    vi.setSystemTime(at("10:00:00"));
    const hub = await openStock();
    await hub.trade(at("09:59:59"), 35_400);
    await hub.expected(at("10:00:02"), 36_000);
    expect(header()).toEqual(TRADED);
  });
});

describe("휴대폰 종목 머리의 등락률 기준", () => {
  it.each(["D", "5m", "W"] as const)("앞 봉 종가와 시세의 전일 종가가 다르면 %s에서 시세의 전일 종가로 잰다", async (period) => {
    usePhoneShellStore.setState({ period });
    await openStock(34_700);
    expect(header()).toEqual(QUOTED);
    expect(usePhoneShellStore.getState().lastStockQuote!.changeRate!.toFixed(2)).toBe("2.02");
  });

  it.each(["D", "5m", "W"] as const)("%s 차트가 과거 봉을 보이면 그 앞 봉 종가로 재고 돌아오면 시세의 전일 종가로 잰다", async (period) => {
    usePhoneShellStore.setState({ period });
    await openStock(34_700);
    await press("과거 봉 도착");
    expect(header()).toEqual({ price: "30,300", change: "▲ +1.00%+300", spoken: false });
    await press("마지막 체결");
    expect(header()).toEqual(QUOTED);
  });

  it.each(["D", "5m", "W"] as const)("%s 차트가 저장 자료를 보이면 앞 봉 종가로 재고 벗어나면 시세의 전일 종가로 잰다", async (period) => {
    usePhoneShellStore.setState({ period });
    await openStock(34_700);
    await press("저장본 도착");
    expect(header()).toEqual(TRADED);
    await press("저장본 해제");
    expect(header()).toEqual(QUOTED);
  });

  it("앞 봉이 없는 과거 봉에는 등락을 보이지 않는다", async () => {
    await openStock(34_700);
    await press("앞 봉 없는 과거 봉 도착");
    expect(screen.getByTestId("phone-stock-price").textContent).toBe("30,300");
    expect(screen.queryByTestId("phone-stock-change")?.textContent ?? "").not.toMatch(/\d/);
  });

  it("과거 봉을 받는 동안에는 보이는 오늘 가격을 시세의 전일 종가로 잰다", async () => {
    usePhoneShellStore.setState({ period: "5m" });
    await openStock(34_700);
    await act(async () => useJumpBadgeStore.getState().setJumpBadge(windowId("phone-stock-chart"), { date: "20261101", viewingDate: null, receiving: true, returningToLive: false, unadjustedDays: [], compareHidden: false }));
    expect(header()).toEqual(QUOTED);
  });

  it("차트가 과거 봉을 보여도 다른 탭의 머리는 오늘 가격과 시세의 전일 종가다", async () => {
    await openStock(34_700);
    await press("과거 봉 도착");
    await openTab("수급");
    expect(header()).toEqual(QUOTED);
  });
});
