// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import { symbolInfoQuery } from "../../api/queries";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import type { WatchColumn } from "../../lib/watchlist";
import { quoteBook } from "../../stores/realtime";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NameCell, QuoteCells, quoteCellIds } from "./QuoteCells";

const CODE = "069500";
const CELLS: readonly WatchColumn[] = ["price", "change", "changeRate", "tradedValue"];
const YESTERDAY_CLOSE = Date.parse("2026-11-26T15:30:00+09:00") / 1000;

resetDomAfterEach();

afterEach(() => {
  quoteBook.clear();
  vi.useRealTimers();
  useServerModeStore.setState({ marketClosedToday: null });
});

interface Opening {
  readonly kind?: SymbolKind;
  readonly nxtEnabled?: boolean;
  readonly closedToday?: boolean;
}

async function openRow(clock: string, { kind = "etf", nxtEnabled = false, closedToday = false }: Opening = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-27T${clock}+09:00`));
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: closedToday });
  stubFetch(({ pathname }) =>
    pathname === "/api/quotes"
      ? { body: [{ symbol: CODE, price: 35_400, change: 400, changeRate: 1.14, volume: 2_500_000, tradedMillionWon: 88_500, t: YESTERDAY_CLOSE, source: "polled", venue: "combined" }] }
      : undefined,
  );
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(CODE).queryKey, { code: CODE, name: "시험 종목", kind, market: "kospi", nxtEnabled });
  quoteBook.lease([CODE]);
  const ids = quoteCellIds("row");
  renderWithProviders(<><NameCell code={CODE} ids={ids}>시험 종목</NameCell><QuoteCells code={CODE} columns={[]} withChange ids={ids} /></>, { client });
  await waitFor(() => expect(quoteBook.get(CODE).quote?.price).toBe(35_400));
  await act(async () => {});
}

const cells = (): (string | undefined)[] => CELLS.map((column) => document.getElementById(`row-${column}`)?.textContent ?? undefined);

const FILLED = ["35,400", "+400", "+1.14%", "885억"];
const BLANK = [undefined, undefined, undefined, undefined];

test.each<SymbolKind>(["common", "etf", "etn"])("KRX 전용 %s는 08:37에 가격·등락·거래대금을 줄표 없이 비운다", async (kind) => {
  await openRow("08:37:00", { kind });
  expect(cells()).toEqual(BLANK);
  expect(document.body.textContent).toBe("시험 종목");
});

test("08:00 전에 보이던 전날 가격은 08:00이 되면 비고 09:00이 지나도 새 값이 없으면 빈 채로 남는다", async () => {
  await openRow("07:59:00");
  expect(cells()).toEqual(FILLED);
  await act(async () => {
    vi.advanceTimersByTime(61_000);
  });
  expect(cells()).toEqual(BLANK);
  await act(async () => {
    vi.advanceTimersByTime(61 * 60_000);
  });
  expect(cells()).toEqual(BLANK);
});

test("NXT에서도 거래되는 종목은 08:37에 전날 가격을 그대로 보인다", async () => {
  await openRow("08:37:00", { nxtEnabled: true });
  expect(cells()).toEqual(FILLED);
});

test("휴장일에는 KRX 전용 종목의 마지막 가격을 그대로 보인다", async () => {
  await openRow("08:37:00", { closedToday: true });
  expect(cells()).toEqual(FILLED);
});

test("09:00 뒤 새로 받은 시세는 마지막 체결이 전날이어도 그대로 보인다", async () => {
  await openRow("09:00:05");
  expect(cells()).toEqual(FILLED);
});
