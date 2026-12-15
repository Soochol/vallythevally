import { environmentManager, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KiwoomThemeList } from "./generated/KiwoomThemeList";
import type { KiwoomThemeMembers } from "./generated/KiwoomThemeMembers";
import { fetchKiwoomThemeMembers, fetchKiwoomThemes, kiwoomThemeMembersQuery, kiwoomThemesQuery } from "./kiwoomThemes";

const LIST_OK: KiwoomThemeList = { periodDays: 20, fetchedAt: 100, themes: [], pages: 1, complete: true, skipped: 0 };
const MEMBERS_OK: KiwoomThemeMembers = { code: "319", periodDays: 5, fetchedAt: 100, changeRate: 2.0, periodReturn: 9.1, members: [], pages: 1, complete: true, skipped: 0 };

let client: QueryClient;

beforeEach(() => {
  environmentManager.setIsServer(() => false);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  client.mount();
});

afterEach(() => {
  client.unmount();
  client.clear();
  vi.unstubAllGlobals();
  environmentManager.setIsServer(() => typeof window === "undefined");
});

test("목록과 구성종목 조회는 기본 1일과 지정한 periodDays·인코딩된 코드를 보낸다", async () => {
  const fetchMock = vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.startsWith("/api/kiwoom-themes/") ? MEMBERS_OK : LIST_OK), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);

  await fetchKiwoomThemes();
  await fetchKiwoomThemes(20);
  await fetchKiwoomThemeMembers("319");
  await fetchKiwoomThemeMembers("A/B", 5);

  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/kiwoom-themes?periodDays=1",
    "/api/kiwoom-themes?periodDays=20",
    "/api/kiwoom-themes/319?periodDays=1",
    "/api/kiwoom-themes/A%2FB?periodDays=5",
  ]);
});

test("서로 다른 periodDays는 별도 쿼리 키로 조회하고 같은 기간은 캐시를 재사용한다", async () => {
  const fetchMock = vi.fn(async (url: string) =>
    new Response(JSON.stringify(url.startsWith("/api/kiwoom-themes/") ? MEMBERS_OK : LIST_OK), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);

  await client.fetchQuery(kiwoomThemesQuery(1));
  await client.fetchQuery(kiwoomThemesQuery(20));
  await client.fetchQuery(kiwoomThemesQuery(20));
  await client.fetchQuery(kiwoomThemeMembersQuery("319", true, 1));
  await client.fetchQuery(kiwoomThemeMembersQuery("319", true, 5));
  await client.fetchQuery(kiwoomThemeMembersQuery("319", true, 5));

  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/kiwoom-themes?periodDays=1",
    "/api/kiwoom-themes?periodDays=20",
    "/api/kiwoom-themes/319?periodDays=1",
    "/api/kiwoom-themes/319?periodDays=5",
  ]);
});
