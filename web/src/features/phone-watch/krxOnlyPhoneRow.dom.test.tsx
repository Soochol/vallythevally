// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { symbolInfoQuery } from "../../api/queries";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { quoteBook } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { PhoneWatchTableView } from "./PhoneWatchTableView";

const CODE = "005935";

resetDomAfterEach();

afterEach(() => {
  quoteBook.clear();
  vi.useRealTimers();
  useServerModeStore.setState({ marketClosedToday: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

async function openTable(clock: string, nxtEnabled: boolean) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-27T${clock}+09:00`));
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "local", marketClosedToday: false });
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, watchColumns: ["price", "changeRate", "tradedValue"] } });
  stubFetch(({ pathname }) =>
    pathname === "/api/quotes"
      ? { body: [{ symbol: CODE, price: 35_400, change: 400, changeRate: 1.14, volume: 0, tradedMillionWon: 0, t: Date.parse("2026-11-26T15:30:00+09:00") / 1000, source: "polled", venue: "combined" }] }
      : undefined,
  );
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(CODE).queryKey, { code: CODE, name: "시험 종목", kind: "common", market: "kospi", nxtEnabled });
  quoteBook.lease([CODE]);
  renderWithProviders(
    <PhoneWatchTableView
      rows={[CODE]}
      allSymbols={[CODE]}
      density="compact"
      activeSymbol=""
      sort={{ key: "manual", direction: "asc" }}
      paddingTop={0}
      paddingBottom={0}
      scrollRef={createRef<HTMLDivElement>()}
      onScrollMetrics={() => {}}
      onSortChange={() => {}}
      onOpenStock={() => {}}
    />,
    { client },
  );
  await waitFor(() => expect(quoteBook.get(CODE).quote?.price).toBe(35_400));
  await act(async () => {});
}

const bodyText = () => document.querySelector("tbody")?.textContent;

test("휴대폰 표는 08:37에 KRX 전용 종목의 이름만 보인다", async () => {
  await openTable("08:37:00", false);
  expect(bodyText()).toBe("시험 종목");
});

test("휴대폰 표는 08:37에 NXT 종목의 시세를 그대로 보인다", async () => {
  await openTable("08:37:00", true);
  expect(bodyText()).toContain("35,400");
});
