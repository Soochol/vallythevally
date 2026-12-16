// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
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
