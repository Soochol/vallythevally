// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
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

resetDomAfterEach();

afterEach(() => {
  marketSocket.stop();
});

test.each<{ readonly coverage: Exclude<BookReplayCoverage, "collected">; readonly expected: string }>([
  { coverage: "day_not_collected", expected: "이 날은 자료가 없습니다" },
  { coverage: "symbol_not_collected", expected: "이 종목은 자료가 없습니다" },
])("이전 체결이 $coverage면 '$expected'를 보인다", async ({ coverage, expected }) => {
  installMockWebSocket(marketSocket);
  const initialTrades: TradePrint[] = Array.from({ length: 60 }, (_, index) => ({
    time: `09:00:${String(59 - index).padStart(2, "0")}`,
    price: 70_000,
    quantity: 10,
    exchange: "krx",
  }));
  stubFetch((call) => {
    if (call.pathname === "/api/symbols/005930/trades") {
      return { body: { symbol: "005930", venue: "combined", trades: initialTrades, skippedRows: 0 } };
    }
    if (call.pathname === "/api/symbols/005930/trades/older") {
      return { body: { symbol: "005930", venue: "combined", coverage, trades: [], nextUntilSec: null, gaps: [] } };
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

  const { client } = renderWithProviders(<TradesWindow id={tradesId} />);
  const tape = await screen.findByTestId("trade-tape");
  Object.defineProperty(tape, "scrollHeight", { value: 2_000, configurable: true });
  Object.defineProperty(tape, "clientHeight", { value: 400, configurable: true });
  Object.defineProperty(tape, "scrollTop", { value: 1_600, writable: true, configurable: true });
  fireEvent.scroll(tape);
  await waitFor(() => expect(screen.getByTestId("trade-older").getAttribute("data-state")).toBe("unavailable"));
  expect(screen.getByTestId("trade-older").textContent).toBe(expected);
  client.clear();
});
