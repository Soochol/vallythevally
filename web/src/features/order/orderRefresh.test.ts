import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ORDER_QUIET_MS, ORDER_REFRESH_SPACING_MS, refreshOrderQueries, refreshWhenQuiet } from "./orderRefresh";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const recordInvalidations = (client: QueryClient) => {
  const sent: { readonly at: number; readonly key: QueryKey }[] = [];
  vi.spyOn(client, "invalidateQueries").mockImplementation(async (filters) => {
    sent.push({ at: Date.now(), key: filters?.queryKey ?? [] });
  });
  return sent;
};

test("조용해진 뒤 새로고침도 쿨다운을 거쳐 같은 조회가 간격 없이 두 번 나가지 않는다", () => {
  const client = new QueryClient();
  const sent = recordInvalidations(client);
  const start = Date.now();
  const account = ["order", "acct"];
  refreshWhenQuiet(client, "acct", [account, ["order", "orderable", "acct"]]);

  vi.advanceTimersByTime(ORDER_QUIET_MS - 50);
  refreshOrderQueries(client, account);
  vi.advanceTimersByTime(50);
  vi.advanceTimersByTime(ORDER_REFRESH_SPACING_MS * 3);

  const openReads = sent.filter((one) => JSON.stringify(one.key) === JSON.stringify(account)).map((one) => one.at - start);
  expect(openReads).toEqual([ORDER_QUIET_MS - 50, ORDER_QUIET_MS - 50 + ORDER_REFRESH_SPACING_MS]);
});

test("쿨다운이 없으면 조용해진 뒤 새로고침은 그 시각에 바로 나간다", () => {
  const client = new QueryClient();
  const sent = recordInvalidations(client);
  const start = Date.now();
  refreshWhenQuiet(client, "acct", [["order", "acct"], ["order", "orderable", "acct"]]);

  vi.advanceTimersByTime(ORDER_QUIET_MS);

  expect(sent.map((one) => [one.at - start, one.key])).toEqual([[ORDER_QUIET_MS, ["order", "acct"]], [ORDER_QUIET_MS, ["order", "orderable", "acct"]]]);
});

test("기다리던 넓은 키가 덮는 좁은 키만 합치고 덮이지 않는 키는 모두 나간다", () => {
  const client = new QueryClient();
  const sent = recordInvalidations(client);
  refreshOrderQueries(client, ["order", "a", "open"]);
  refreshOrderQueries(client, ["order", "a", "open"]);
  refreshOrderQueries(client, ["order", "a"]);
  refreshOrderQueries(client, ["order", "orderable", "a"]);
  sent.length = 0;

  vi.advanceTimersByTime(ORDER_REFRESH_SPACING_MS);

  expect(sent.map((one) => one.key)).toEqual([["order", "a"], ["order", "orderable", "a"]]);
});
