import { environmentManager, focusManager, onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EMPTY_REFETCH_STATUS } from "../lib/screener";
import type { Screen } from "./generated/Screen";
import type { ScreenerHistoryRequest } from "./generated/ScreenerHistoryRequest";
import type { ScreenerHistoryResult } from "./generated/ScreenerHistoryResult";
import type { ScreenerStatus } from "./generated/ScreenerStatus";
import type { Screens } from "./generated/Screens";
import { ApiRequestError } from "./http";
import { runScreenHistory, saveScreens, screenerCommands, ScreenerHistoryRefusedError, screenerStatusQuery, screensQuery } from "./screener";

const idle: ScreenerStatus = { lastDay: "2026-11-10", needDay: "2026-11-10", todayAvailable: false, fullHistory: { done: 28, total: 28 }, unconfirmed: 0, update: null, refetch: EMPTY_REFETCH_STATUS };
const running: ScreenerStatus = { ...idle, update: { phase: "recent", done: 0, total: 28, error: null, full: false, origin: "manual" } };
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

let client: QueryClient;
let statusReads: number;
let answerStatus: () => Promise<Response>;

beforeEach(() => {
  environmentManager.setIsServer(() => false);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  client.mount();
  statusReads = 0;
  answerStatus = async () => reply(idle);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init: RequestInit) => {
      if (init.method === "POST") return reply(running);
      statusReads++;
      return answerStatus();
    }),
  );
});

afterEach(() => {
  client.unmount();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  environmentManager.setIsServer(() => typeof window === "undefined");
});

const statusObserver = () => new QueryObserver(client, screenerStatusQuery(1_000));
const watchStatus = () => statusObserver().subscribe(() => {});
const cached = () => client.getQueryData<ScreenerStatus>(screenerStatusQuery(1_000).queryKey);

test("업데이트 명령보다 먼저 떠난 상태 조회가 늦게 와도 명령이 돌려준 진행 상태를 덮지 않고, 명령 뒤에 다시 묻는다", async () => {
  const stop = watchStatus();
  await vi.waitFor(() => expect(cached()).toEqual(idle));

  let answerLate!: () => void;
  answerStatus = () => new Promise((resolve) => (answerLate = () => resolve(reply(idle))));
  void client.refetchQueries({ queryKey: screenerStatusQuery(1_000).queryKey });
  await vi.waitFor(() => expect(statusReads).toBe(2));

  answerStatus = async () => reply(running);
  await screenerCommands(client).start(false);
  answerLate();
  await vi.waitFor(() => expect(statusReads).toBe(3));
  await new Promise((resolve) => setTimeout(resolve, 10));

  expect(cached()?.update?.phase).toBe("recent");
  stop();
});

test("업데이트가 없으면 KST 20:00과 자정 바로 뒤에만 상태를 다시 묻는다", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-11-11T19:58:00+09:00"), toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  const stop = watchStatus();
  await vi.advanceTimersByTimeAsync(0);
  expect(statusReads).toBe(1);

  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(statusReads).toBe(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(statusReads).toBe(2);

  await vi.advanceTimersByTimeAsync(3 * 3_600_000 + 59 * 60_000);
  expect(statusReads).toBe(2);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(statusReads).toBe(3);
  stop();
});

test("탭이 다시 보이면 상태를 다시 묻는다", async () => {
  const stop = watchStatus();
  await vi.waitFor(() => expect(cached()).toEqual(idle));
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await vi.waitFor(() => expect(statusReads).toBe(2));
  focusManager.setFocused(undefined);
  stop();
});

test("상태를 한 번 읽은 뒤 탭 복귀 조회가 실패하면 이전 상태를 유지한 채 오류를 기록하고, 다시 읽으면 오류가 지워진다", async () => {
  const observer = statusObserver();
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => expect(cached()).toEqual(idle));
  expect(observer.getCurrentResult().data).toEqual(idle);
  expect(observer.getCurrentResult().error).toBeNull();

  answerStatus = async () => new Response(JSON.stringify({ error: { code: "internal", message: "저장소를 열지 못했습니다" } }), { status: 500 });
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await vi.waitFor(() => expect(observer.getCurrentResult().error?.message).toBe("저장소를 열지 못했습니다"));
  expect(observer.getCurrentResult().data).toEqual(idle);

  answerStatus = async () => reply(idle);
  await observer.refetch();
  expect(observer.getCurrentResult().data).toEqual(idle);
  expect(observer.getCurrentResult().error).toBeNull();
  focusManager.setFocused(undefined);
  stop();
});

const high: Screen = { id: "a", name: "고가 200일 신고가", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 200 }] };
const close: Screen = { ...high, id: "b", name: "종가 60일 신고가", conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "close", n: 60 }] };
const volume: Screen = { ...high, id: "c", name: "신고거래량", conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "volume", n: 60 }] };

function screensServer(initial: Screens) {
  let stored = initial;
  const puts: Screens[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      if (path !== "/api/screens") return reply(idle);
      if (init.method !== "PUT") return reply(stored);
      const sent = JSON.parse(init.body as string) as Screens;
      puts.push(sent);
      if (sent.revision <= stored.revision) {
        return new Response(JSON.stringify({ error: { code: "stale_revision", message: `더 새 편집(revision ${stored.revision})이 이미 저장돼 있습니다` } }), { status: 409 });
      }
      stored = sent;
      return reply(stored);
    }),
  );
  return {
    puts,
    stored: () => stored,
    saveElsewhere: (screens: Screen[]) => (stored = { screens, revision: stored.revision + 1 }),
  };
}

const watchScreens = async () => {
  const stop = new QueryObserver(client, screensQuery).subscribe(() => {});
  await vi.waitFor(() => expect(client.getQueryData(screensQuery.queryKey)).toBeDefined());
  return { stop, opened: client.getQueryData<Screens>(screensQuery.queryKey)! };
};
const replace = (screen: Screen) => (list: readonly Screen[]) => list.map((s) => (s.id === screen.id ? screen : s));

test("조건식을 저장하면 목록 전체를 보내고, 서버가 받은 목록이 패널의 목록이 된다", async () => {
  const server = screensServer({ screens: [high], revision: 1_762_000_000_000 });
  const { stop, opened } = await watchScreens();
  expect(await saveScreens(client, [...opened.screens, close], opened.revision)).toEqual({ kind: "ok", saved: { screens: [high, close], revision: opened.revision + 1 } });
  expect(server.stored().screens).toEqual([high, close]);
  expect(client.getQueryData(screensQuery.queryKey)).toEqual(server.stored());
  stop();
});

test("다른 탭이 먼저 저장했으면 이 탭의 낡은 목록으로 덮어쓰지 않고, 새로 읽은 목록을 돌려주며 그 목록 위에서만 다시 저장된다", async () => {
  const server = screensServer({ screens: [high], revision: 1_762_000_000_000 });
  const { stop, opened } = await watchScreens();
  server.saveElsewhere([high, volume]);

  const outcome = await saveScreens(client, [...opened.screens, close], opened.revision);
  expect(outcome).toEqual({ kind: "stale", latest: server.stored() });
  expect(server.stored().screens).toEqual([high, volume]);
  expect(server.puts).toHaveLength(1);
  expect(client.getQueryData(screensQuery.queryKey)).toEqual(server.stored());

  if (outcome.kind !== "stale") throw new Error("충돌이어야 한다");
  expect((await saveScreens(client, [...outcome.latest.screens, close], outcome.latest.revision)).kind).toBe("ok");
  expect(server.stored().screens).toEqual([high, volume, close]);
  stop();
});

test("편집을 연 뒤 재연결로 목록을 다시 읽어도 연 때의 목록을 기준으로 보내서, 다른 탭이 바꾼 같은 조건식을 덮지 않는다", async () => {
  const server = screensServer({ screens: [high, close], revision: 1_762_000_000_000 });
  const { stop, opened } = await watchScreens();
  const halted: Screen = { ...high, exclude: ["trading_halted"] };
  server.saveElsewhere([halted, close]);

  onlineManager.setOnline(false);
  onlineManager.setOnline(true);
  await vi.waitFor(() => expect(client.getQueryData(screensQuery.queryKey)).toEqual(server.stored()));

  const renamed: Screen = { ...high, name: "고가 200일 신고가 고침" };
  expect(await saveScreens(client, replace(renamed)(opened.screens), opened.revision)).toEqual({ kind: "stale", latest: server.stored() });
  expect(server.stored().screens).toEqual([halted, close]);
  expect(server.puts).toHaveLength(1);
  stop();
});

const returnToTab = () => {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  focusManager.setFocused(undefined);
};
const mine: Screen = { ...high, id: "d", conditions: [{ kind: "custom_indicator", period: "D", recentBars: 3, indicatorId: "a", output: { from: "variable", name: "신호" }, test: { kind: "holds" } }] };

test.each([["있는", mine], ["없는", high]])("내 지표 조건이 %s 목록도 탭으로 돌아올 때 한 번 다시 읽어 다른 탭이 고친 조건식을 보인다", async (_, screen) => {
  const server = screensServer({ screens: [screen], revision: 1 });
  const { stop } = await watchScreens();
  const second = await watchScreens();
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  const before = vi.mocked(fetch).mock.calls.length;
  server.saveElsewhere([{ ...screen, name: "고친 이름" }]);
  returnToTab();
  await vi.waitFor(() => expect(client.getQueryData(screensQuery.queryKey)).toEqual(server.stored()));
  expect(vi.mocked(fetch).mock.calls.length - before).toBe(1);
  second.stop();
  stop();
});

test("로그인 전이라 거절된 조건식 목록은 탭으로 돌아와도 다시 요청하지 않는다", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "signed_out", message: "로그인이 필요합니다" } }), { status: 401 })));
  const stop = new QueryObserver(client, screensQuery).subscribe(() => {});
  await vi.waitFor(() => expect(client.getQueryState(screensQuery.queryKey)?.status).toBe("error"));
  returnToTab();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fetch).toHaveBeenCalledTimes(1);
  stop();
});

test("runScreenHistory는 /api/screener/history에 요청을 보내고 결과를 반환한다", async () => {
  const req: ScreenerHistoryRequest = { screen: high, from: "2025-12-19", to: "2026-12-18", sort: "day_desc" };
  const historyResult: ScreenerHistoryResult = {
    from: "2025-12-19",
    to: "2026-12-18",
    total: 1,
    symbols: 1,
    rows: [{ symbol: "005930", name: "삼성전자", day: "2026-11-18", close: 71000, changeRate: 2.5, tradedMillionWon: 50000 }],
    truncated: false,
    excluded: { refused: [], noData: 0, listedTooShort: 0, historyShort: 0 },
    skippedExcludes: [],
  };
  let capturedPath = "";
  let capturedBody: unknown = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      capturedPath = path;
      capturedBody = JSON.parse(init.body as string);
      return reply(historyResult);
    }),
  );

  const res = await runScreenHistory(req);
  expect(capturedPath).toBe("/api/screener/history");
  expect(capturedBody).toEqual(req);
  expect(res).toEqual(historyResult);

  const skippedResult: ScreenerHistoryResult = {
    ...historyResult,
    skippedExcludes: ["managed", "trading_halted"],
  };
  vi.stubGlobal("fetch", vi.fn(async () => reply(skippedResult)));
  const resWithSkipped = await runScreenHistory(req);
  expect(resWithSkipped.skippedExcludes).toEqual(["managed", "trading_halted"]);
});

test("runScreenHistory는 HTTP 422 ScreenerHistoryRefused를 ScreenerHistoryRefusedError로 파싱한다", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({
      error: { code: "bad_request", reason: "unsupported", message: "과거 실행 불가 조건", retryAt: null, manualActionRequired: false },
      refused: [
        { target: { kind: "condition", index: 0 }, reason: "순위 조건은 지난 날짜에는 실행할 수 없습니다" },
        { target: { kind: "condition", index: 1 }, reason: "주봉·월봉 조건은 지난 날짜에는 실행할 수 없습니다" },
      ],
    }), { status: 422 })),
  );

  const err = await runScreenHistory({ screen: high, from: "2025-12-19", to: "2026-12-18" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ScreenerHistoryRefusedError);
  expect(err).toBeInstanceOf(ApiRequestError);
  const refusedErr = err as ScreenerHistoryRefusedError;
  expect(refusedErr.message).toBe("과거 실행 불가 조건");
  expect(refusedErr.refused).toHaveLength(2);
  expect(refusedErr.refused[0]).toEqual({ target: { kind: "condition", index: 0 }, reason: "순위 조건은 지난 날짜에는 실행할 수 없습니다" });
});
