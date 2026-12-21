// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { BookReplayCoverage } from "../../api/generated/BookReplayCoverage";
import type { TradePrint } from "../../api/generated/TradePrint";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { TradesWindow } from "./TradesWindow";

const KST_1000 = Date.parse("2026-11-09T10:00:00+09:00") / 1000;

resetDomAfterEach();

afterEach(() => {
  marketSocket.stop();
});

function setupUnlinkedTrades(initialTrades: TradePrint[] = [], olderCoverage?: Exclude<BookReplayCoverage, "collected">) {
  const ws = installMockWebSocket(marketSocket);
  stubFetch((call) => {
    if (call.pathname === "/api/symbols/005930/trades") {
      return { body: { symbol: "005930", venue: "combined", trades: initialTrades, skippedRows: 0 } };
    }
    if (call.pathname === "/api/symbols/005930/trades/older" && olderCoverage !== undefined) {
      return { body: { symbol: "005930", venue: "combined", coverage: olderCoverage, trades: [], nextUntilSec: null, gaps: [] } };
    }
    if (call.pathname === "/api/symbols/005930/tape-velocity") {
      return { body: { symbol: "005930", period: "1m", state: "ready", points: [] } };
    }
    if (call.pathname === "/api/symbols/005930/day-summary") {
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          price: 70_000,
          previousClose: 70_000,
          open: null,
          high: null,
          low: null,
          volume: null,
          tradeValueWon: null,
          t: null,
        },
      };
    }
    if (call.pathname === "/api/symbols/005930") {
      return { body: { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    return { body: {} };
  });

  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const tradesId = useLayoutStore.getState().openWindow("trades", undefined, { link: null })!;
  useSelectionStore.setState({ activeCell: cell });
  const rendered = renderWithProviders(<TradesWindow id={tradesId} />);
  return { ...rendered, ws };
}

test.each<{ readonly coverage: Exclude<BookReplayCoverage, "collected">; readonly expected: string }>([
  { coverage: "day_not_collected", expected: "이 날은 자료가 없습니다" },
  { coverage: "symbol_not_collected", expected: "이 종목은 자료가 없습니다" },
])("이전 체결이 $coverage면 '$expected'를 보인다", async ({ coverage, expected }) => {
  const initialTrades: TradePrint[] = Array.from({ length: 60 }, (_, index) => ({
    time: `09:00:${String(59 - index).padStart(2, "0")}`,
    price: 70_000,
    quantity: 10,
    exchange: "krx",
  }));
  const { client } = setupUnlinkedTrades(initialTrades, coverage);
  const tape = await screen.findByTestId("trade-tape");
  Object.defineProperty(tape, "scrollHeight", { value: 2_000, configurable: true });
  Object.defineProperty(tape, "clientHeight", { value: 400, configurable: true });
  Object.defineProperty(tape, "scrollTop", { value: 1_600, writable: true, configurable: true });
  fireEvent.scroll(tape);
  await waitFor(() => expect(screen.getByTestId("trade-older").getAttribute("data-state")).toBe("unavailable"));
  expect(screen.getByTestId("trade-older").textContent).toBe(expected);
  client.clear();
});

test("체결강도 점이 0개 또는 1개면 추이선을 그리지 않는다", async () => {
  const { client, container, ws } = setupUnlinkedTrades();
  await waitFor(() => expect(ws.subsOf("trades", "005930").length).toBeGreaterThan(0));
  const sub = ws.subsOf("trades", "005930").at(-1)!;

  expect(container.querySelector("[data-testid=trade-strength-trend]")).toBeNull();

  act(() => {
    ws.emit({
      type: "feed_trades",
      sub,
      seq: 1,
      trades: [{ t: KST_1000 + 1, price: 70_100, qty: 10, venue: "krx", strength: 108.5 }],
    });
  });
  await waitFor(() => expect(screen.getByTestId("trade-strength").textContent).toBe("108.50%"));
  expect(container.querySelector("[data-testid=trade-strength-trend]")).toBeNull();
  client.clear();
});

test("미연동 체결 창에서도 체결강도 점이 2개 이상이면 추이선은 요약 줄에만 그려진다", async () => {
  const { client, container, ws } = setupUnlinkedTrades();
  await waitFor(() => expect(ws.subsOf("trades", "005930").length).toBeGreaterThan(0));
  const sub = ws.subsOf("trades", "005930").at(-1)!;

  act(() => {
    ws.emit({
      type: "feed_trades",
      sub,
      seq: 1,
      trades: [
        { t: KST_1000 + 1, price: 70_100, qty: 10, venue: "krx", strength: 108.5 },
        { t: KST_1000 + 2, price: 70_200, qty: 12, venue: "krx", strength: 112.25 },
      ],
    });
  });
  await waitFor(() => expect(screen.getByTestId("trade-strength").textContent).toBe("112.25%"));
  expect(container.querySelector(".tr-toolbar")).not.toBeNull();
  expect(container.querySelector(".tr-toolbar [data-testid=trade-strength-trend]")).toBeNull();
  expect(container.querySelector(".tr-summary [data-testid=trade-strength-trend]")).not.toBeNull();
  client.clear();
});
