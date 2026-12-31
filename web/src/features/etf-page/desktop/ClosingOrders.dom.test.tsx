// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { EtfLeverage } from "../../../api/generated/EtfLeverage";
import { renderWithProviders, stubFetch } from "../../../test/domHarness";
import { resetDomAfterEach } from "../../../test/domSetup";
import { ClosingOrders } from "./ClosingOrders";

const LEVERAGE: EtfLeverage = {
  rows: [{ target: "kospi200", rateCode: "069500", exposures: [{ date: "2026-11-19", fullMoveWon: 5e12, funds: [] }], usualWon: 5e10, usualDays: 20 }],
};

resetDomAfterEach();
afterEach(() => void vi.useRealTimers());

function renderAt(time: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(time) });
  const fetched = stubFetch(({ pathname }) => ({
    body: pathname === "/api/etf/leverage" ? LEVERAGE : [{ symbol: "069500", name: "KODEX 200", price: 36_000, changeRate: 2, t: Date.parse("2026-11-20T14:29:00+09:00") / 1000 }],
  }));
  return { ...renderWithProviders(<ClosingOrders />), fetched };
}

test("정규장 마지막 한 시간에는 마감 주문 어림을 한 줄로 알린다", async () => {
  const { client } = renderAt("2026-11-20T14:31:00+09:00");
  expect((await screen.findByRole("note")).textContent).toBe("레버리지 ETF 마감 주문 어림 지금 등락률로 마감하면 모두 더해 약 1,000억원어치를 사야 합니다. 코스피200이 평소의 2.0배로 가장 큽니다");
  client.clear();
});

test.each([["그보다 이른 때", "2026-11-20T14:29:00+09:00", 0], ["장이 끝난 뒤", "2026-11-20T15:30:00+09:00", 0], ["오늘 거래가 없는 날", "2026-11-21T14:40:00+09:00", 2]])("%s에는 알리지 않는다", async (_, time, calls) => {
  const { client, fetched } = renderAt(time);
  await waitFor(() => expect(fetched.callsTo("GET", "/api/etf/leverage").length + fetched.callsTo("GET", "/api/quotes").length).toBe(calls));
  expect(screen.queryByRole("note")).toBeNull();
  client.clear();
});
