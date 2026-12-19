// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { kstDay } from "../../lib/kst";
import { createTestQueryClient, jsonResponse, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { clearAfterHoursCache } from "./afterHoursCache";
import type { ShownAfterHours } from "./afterHoursSlot";
import { useAfterHoursTotals } from "./useAfterHoursTotals";

const DAY = kstDay(Date.parse("2026-11-18T09:00:00+09:00") / 1000);
const shown = (live: boolean): ShownAfterHours => ({ slot: { session: "pre", day: DAY }, live });
const closeBody = (askQty: number) => ({ symbol: "005930", date: "20261118", session: "pre", totals: { t: Date.parse("2026-11-18T08:40:50+09:00") / 1000, askQty, bidQty: 7 } });

afterEach(() => {
  clearAfterHoursCache();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  vi.unstubAllGlobals();
});

resetDomAfterEach();

test("구간이 끝나 다시 물어도 같은 종목·구간의 앞 서버 값을 새 값이 올 때까지 유지한다", async () => {
  installDomShims();
  let release!: () => void;
  const second = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  stubFetch(async (call) => {
    if (call.pathname !== "/api/symbols/005930/after-hours") return jsonResponse({}, 404);
    asked += 1;
    if (asked === 2) await second;
    return jsonResponse(closeBody(asked === 1 ? 11 : 22));
  });
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender } = renderHook(({ live }) => useAfterHoursTotals({ code: "005930", shown: shown(live), feed: null, asking: true }), { wrapper, initialProps: { live: true } });
  await waitFor(() => expect(result.current?.askQty).toBe(11));

  rerender({ live: false });
  await waitFor(() => expect(asked).toBe(2));
  expect(result.current?.askQty).toBe(11);

  release();
  await waitFor(() => expect(result.current?.askQty).toBe(22));
});

test("개장 지연일(수능) 다음 날 아침에도 전일 16:59 장후 잔량을 서버 응답에서 표시한다", async () => {
  installDomShims();
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
  });
  const csatDay = kstDay(Date.parse("2026-11-19T12:00:00+09:00") / 1000);
  const csatPost = { t: Date.parse("2026-11-19T16:59:58+09:00") / 1000, askQty: 4_200, bidQty: 100 };
  stubFetch(async (call) => {
    if (call.pathname !== "/api/symbols/005930/after-hours") return jsonResponse({}, 404);
    return jsonResponse({ symbol: "005930", date: "20261119", session: "post", totals: csatPost });
  });
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const csatShown: ShownAfterHours = { slot: { session: "post", day: csatDay }, live: false };
  const { result } = renderHook(
    () => useAfterHoursTotals({ code: "005930", shown: csatShown, feed: null, asking: true }),
    { wrapper },
  );
  await waitFor(() => expect(result.current).toEqual(csatPost));
});

test("tradingHours 갱신으로 closeUntil이 바뀌면 staleTime Infinity에 묶이지 않고 다시 조회한다", async () => {
  installDomShims();
  const afterDefaultSettleMs = Date.parse("2026-11-19T16:15:00+09:00");
  useServerClock.setState({ serverTimeOrigin: afterDefaultSettleMs - performance.now() });
  const csatDay = kstDay(afterDefaultSettleMs / 1000);
  const csatPost = { t: Date.parse("2026-11-19T16:59:58+09:00") / 1000, askQty: 4_200, bidQty: 100 };
  let asked = 0;
  stubFetch(async (call) => {
    if (call.pathname !== "/api/symbols/005930/after-hours") return jsonResponse({}, 404);
    asked += 1;
    return jsonResponse({ symbol: "005930", date: "20261119", session: "post", totals: asked === 1 ? null : csatPost });
  });
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const csatShown: ShownAfterHours = { slot: { session: "post", day: csatDay }, live: false };
  const { result } = renderHook(
    () => useAfterHoursTotals({ code: "005930", shown: csatShown, feed: null, asking: true }),
    { wrapper },
  );
  await waitFor(() => expect(asked).toBe(1));
  expect(result.current).toBeNull();

  act(() => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });
  });

  await waitFor(() => expect(asked).toBe(2));
  await waitFor(() => expect(result.current).toEqual(csatPost));
});
