// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { realizedWindows, type DayRange } from "../../journal/realizedSales";
import { resetDomAfterEach } from "../../test/domSetup";
import { unsettledRealizedSales, useRealizedSales } from "./useRealizedSales";

resetDomAfterEach();

const ACCOUNT = "kiwoom:synthetic";
const TODAY = "2027-01-01";
const asked: DayRange[] = [];
let answers: (() => void)[] = [];

vi.mock("../../orders/start", () => ({
  ordersRuntime: () => ({
    orders: {
      realizedSales: (_account: string, range: DayRange) => {
        asked.push(range);
        return new Promise((resolve) => answers.push(() => resolve([])));
      },
    },
  }),
}));

afterEach(() => {
  asked.length = 0;
  answers = [];
});

test("긴 기간은 열 묶음씩 이어 묻고 다 받은 뒤에 답을 준다", async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const windows = realizedWindows(ACCOUNT, ["2020-01-01", TODAY], TODAY);
  const { result } = renderHook(() => useRealizedSales(ACCOUNT, windows, true, TODAY), { wrapper });
  await waitFor(() => expect(asked).toHaveLength(10));

  act(() => answers.splice(0, 3).forEach((answer) => answer()));
  await waitFor(() => expect(asked).toHaveLength(13));
  expect(result.current.data).toBeUndefined();

  while (result.current.data === undefined) {
    const before = asked.length;
    act(() => answers.splice(0).forEach((answer) => answer()));
    await waitFor(() => expect(asked.length > before || result.current.data !== undefined).toBe(true));
  }
  expect(asked).toEqual(windows);

  act(() => void client.invalidateQueries(unsettledRealizedSales(ACCOUNT, TODAY)));
  await waitFor(() => expect(asked).toHaveLength(windows.length + 1));
  expect(asked.at(-1)).toEqual(windows[0]);
});
