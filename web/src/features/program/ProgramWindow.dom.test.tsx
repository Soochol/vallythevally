// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../api/serverClock";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { pointForTest, unpointAllForTest } from "../../test/replayFixtures";
import { resetDomAfterEach } from "../../test/domSetup";
import { ProgramWindow } from "./ProgramWindow";

resetDomAfterEach();

afterEach(() => {
  unpointAllForTest();
  useUiStore.getState().setBookReplay(false);
  useServerClock.setState({ serverTimeOrigin: null });
});

test("순매수 수량이 양수이고 금액이 음수면 금액 표식은 down 방향을 따른다", async () => {
  stubFetch((call) => {
    if (call.pathname === "/api/symbols/005930/program-trades") {
      return {
        body: {
          symbol: "005930",
          skippedRows: 0,
          points: [
            {
              time: "09:10:00",
              price: 70_000,
              buyQuantity: 500,
              sellQuantity: 400,
              netQuantity: 100,
              buyAmount: 30_000_000,
              sellAmount: 153_000_000,
              netAmount: -123_000_000,
            },
          ],
        },
      };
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
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chartWindows(useLayoutStore.getState().layout)[0]!.link })!;
  useSelectionStore.setState({ activeCell: cell });

  const { client } = renderWithProviders(<ProgramWindow id={programId} />);
  expect(await screen.findByTestId("program-net-qty")).toBeTruthy();
  expect(screen.queryByTestId("program-net-amount")).toBeNull();
  const toggle = screen.getByTestId("program-net-toggle");
  const head = toggle.closest(".pg-summary");
  expect(head?.getAttribute("data-direction")).toBe("up");

  fireEvent.click(toggle);
  const amount = screen.getByTestId("program-net-amount");
  expect(head?.getAttribute("data-direction")).toBe("up");
  expect(amount.getAttribute("data-dir")).toBe("down");
  expect(amount.textContent).toBe("−1.23억원");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(useLayoutStore.getState().layout.windows.find((w) => w.id === programId)).toMatchObject({ kind: "program", unit: "amount" });

  fireEvent.click(toggle);
  expect(screen.getByTestId("program-net-qty")).toBeTruthy();
  expect(screen.queryByTestId("program-net-amount")).toBeNull();
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(useLayoutStore.getState().layout.windows.find((w) => w.id === programId)).not.toHaveProperty("unit");
  client.clear();
});

test("수집된 날 첫 프로그램 체결 이전과 KRX 아카이브 날은 기존 past 안내를 유지한다", async () => {
  const bar = barInterval(Date.parse("2026-11-06T09:00:00+09:00") / 1000, "5m");
  let venueScope: "krx_archive" | undefined;
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === "/api/symbols/005930/book-replay/days") {
      return { body: { symbol: "005930", days: ["20261106"] } };
    }
    if (call.pathname === "/api/symbols/005930/book-replay/program") {
      return {
        body: {
          symbol: "005930",
          date: "20261106",
          coverage: "collected",
          venueScope,
          previousClose: 70_000,
          gaps: [],
          rows: [],
        },
      };
    }
    if (call.pathname === "/api/symbols/005930/program-trades") {
      return { body: { symbol: "005930", skippedRows: 0, points: [] } };
    }
    if (call.pathname === "/api/symbols/005930") {
      return { body: { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    return { body: {} };
  });

  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-09T10:00:00+09:00") - performance.now() });
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chartWindows(useLayoutStore.getState().layout)[0]!.link })!;
  useSelectionStore.setState({ activeCell: cell });
  useUiStore.getState().setBookReplay(true);
  pointForTest("005930", bar, 70_000, cell);

  const first = renderWithProviders(<ProgramWindow id={programId} />);
  expect(await screen.findByText("이 시각까지 프로그램 매매 자료가 없습니다")).toBeTruthy();
  expect(screen.getByTestId("program-window").getAttribute("data-replay")).toBe("past");
  first.unmount();
  first.client.clear();

  venueScope = "krx_archive";
  const archive = renderWithProviders(<ProgramWindow id={programId} />);
  expect(await screen.findByText("KRX 아카이브에는 프로그램 매매 데이터가 없습니다")).toBeTruthy();
  expect(screen.getByTestId("program-window").getAttribute("data-replay")).toBe("past");
  archive.client.clear();
});

test("프로그램 복기는 archiveDays를 제외하고 실제 프로그램 수집 첫 날부터 있습니다를 보인다", async () => {
  const bar = barInterval(Date.parse("2026-11-01T09:00:00+09:00") / 1000, "5m");
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === "/api/symbols/005930/book-replay/days") {
      return {
        body: {
          symbol: "005930",
          days: ["20261102", "20261106"],
          archiveDays: ["20261102"],
        },
      };
    }
    if (call.pathname === "/api/symbols/005930/book-replay/program") {
      return {
        body: {
          symbol: "005930",
          date: "20261101",
          coverage: "day_not_collected",
          previousClose: null,
          gaps: [],
          rows: [],
        },
      };
    }
    if (call.pathname === "/api/symbols/005930/program-trades") {
      return { body: { symbol: "005930", skippedRows: 0, points: [] } };
    }
    if (call.pathname === "/api/symbols/005930") {
      return { body: { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "stock", nxtEnabled: true } };
    }
    return { body: {} };
  });

  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-09T10:00:00+09:00") - performance.now() });
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const programId = useLayoutStore.getState().openWindow("program", undefined, { link: chartWindows(useLayoutStore.getState().layout)[0]!.link })!;
  useSelectionStore.setState({ activeCell: cell });
  useUiStore.getState().setBookReplay(true);
  pointForTest("005930", bar, 70_000, cell);

  const view = renderWithProviders(<ProgramWindow id={programId} />);
  expect(await screen.findByText("이 날짜 이전 자료는 없습니다")).toBeTruthy();
  expect(await screen.findByText("11/06부터 있습니다")).toBeTruthy();
  view.client.clear();
});
