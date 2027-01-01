// @vitest-environment happy-dom
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JournalEntry } from "../../api/generated/contract/JournalEntry";
import type { JournalMonth } from "../../api/generated/contract/JournalMonth";
import { opaqueAccountRef } from "../../journal/opaqueAccount";
import { resetDomAfterEach } from "../../test/domSetup";
import { leaveTab, returnToTab } from "../../test/tabReturn";
import { buildRoundTrips } from "./journalEngine";
import type { StoredDayExecutions } from "./journalTypes";
import { usePublicJournalNotes } from "./usePublicJournalNotes";
import "../../journal/journalDocuments";

resetDomAfterEach();

const ACCOUNT = "acct-synthetic";
const RANGE = ["2026-12-01", "2026-12-31"] as const;

let stored: JournalEntry[] = [];
let version = 0;

function execution(orderNo: string, side: "buy" | "sell", quantity: number, time: string): StoredDayExecutions["executions"][number] {
  return {
    orderNo,
    code: "005930",
    name: "삼성전자",
    side,
    quantity,
    price: 70_000,
    time,
    venue: "krx",
    mfePct: null,
    maePct: null,
    fillAt: null,
  };
}

const RECENT_DAY: StoredDayExecutions = {
  day: "2026-12-23",
  executions: [execution("B2", "buy", 10, "09:05:00"), execution("S", "sell", 20, "10:00:00")],
};
const EARLIER_DAY: StoredDayExecutions = {
  day: "2026-12-22",
  executions: [execution("B1", "buy", 10, "09:10:00")],
};

const partialTrades = buildRoundTrips([RECENT_DAY], WEEKDAY_CALENDAR);
const fullTrades = buildRoundTrips([EARLIER_DAY, RECENT_DAY], WEEKDAY_CALENDAR);

async function storedNote(day: string, orderNo: string, memo: string): Promise<JournalEntry> {
  return { accountRef: await opaqueAccountRef(ACCOUNT), day, orderNo, code: "005930", memo, tags: [] };
}

function renderNotes(initialTrades: typeof fullTrades, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ trades }) => usePublicJournalNotes(enabled, ACCOUNT, RANGE, trades), {
    wrapper,
    initialProps: { trades: initialTrades },
  });
}

beforeEach(() => {
  stored = [];
  version = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        stored = (JSON.parse(String(init.body)) as { body: JournalMonth }).body.entries;
        version += 1;
      }
      return Response.json({ id: "2026-12", version, deleted: false, body: { revision: version, entries: stored } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("받는 중에 쓴 메모는 앞날의 매수가 더해져 첫 매수가 바뀐 뒤에도 같은 거래에 보인다", async () => {
  const [partial] = partialTrades;
  const [full] = fullTrades;
  expect(partial!.buys.map((buy) => buy.orderNo)).toEqual(["B2"]);
  expect(full!.buys.map((buy) => buy.orderNo)).toEqual(["B1", "B2"]);

  const view = renderNotes(partialTrades);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  act(() => view.result.current.saveMemo(partial!, "받는 중에 쓴 메모", []));
  await waitFor(() => expect(view.result.current.saveStateOf(partial!.id).status).toBe("saved"));
  expect(stored).toMatchObject([{ day: "2026-12-23", orderNo: "B2", memo: "받는 중에 쓴 메모" }]);

  view.rerender({ trades: fullTrades });
  await waitFor(() => expect(view.result.current.notes[full!.id]?.memo).toBe("받는 중에 쓴 메모"));
});

test("첫 매수 주문에 묶어 저장한 메모는 그대로 보인다", async () => {
  stored = [await storedNote("2026-12-22", "B1", "첫 매수 메모")];
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[fullTrades[0]!.id]?.memo).toBe("첫 매수 메모"));
});

test("한 거래에 메모가 둘이면 첫 매수에 가까운 것을 보인다", async () => {
  stored = [await storedNote("2026-12-23", "B2", "나중 매수 메모"), await storedNote("2026-12-22", "B1", "첫 매수 메모")];
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[fullTrades[0]!.id]?.memo).toBe("첫 매수 메모"));
});

test("첫 매수에 차트 정보만 있으면 나중 매수에 쓴 메모를 보인다", async () => {
  const chartOnly = { ...(await storedNote("2026-12-22", "B1", "")), chart: { indicators: ["ma"] } };
  stored = [chartOnly, await storedNote("2026-12-23", "B2", "나중 매수 메모")];
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[fullTrades[0]!.id]?.memo).toBe("나중 매수 메모"));
});

test("나중 매수에 묶인 메모를 고치거나 지우면 그 자리에 반영되어 옛 메모가 되살아나지 않는다", async () => {
  const [full] = fullTrades;
  stored = [await storedNote("2026-12-23", "B2", "옛 메모")];
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[full!.id]?.memo).toBe("옛 메모"));

  act(() => view.result.current.saveMemo(full!, "고친 메모", []));
  await waitFor(() => expect(stored).toMatchObject([{ orderNo: "B2", memo: "고친 메모" }]));
  await waitFor(() => expect(view.result.current.saveStateOf(full!.id).status).toBe("saved"));
  expect(stored).toHaveLength(1);

  act(() => view.result.current.saveMemo(full!, "", []));
  await waitFor(() => expect(stored).toEqual([]));
  await waitFor(() => expect(view.result.current.notes[full!.id]).toBeUndefined());
});

const NOVEMBER_BUY: StoredDayExecutions = { day: "2026-11-30", executions: [execution("N1", "buy", 10, "09:10:00")] };
const DECEMBER_SELL: StoredDayExecutions = { day: "2026-12-23", executions: [execution("S1", "sell", 10, "10:00:00")] };

function stubMonthDocuments(entriesByMonth: Readonly<Record<string, readonly JournalEntry[]>>) {
  const requested: string[] = [];
  const held = new Map<string, Promise<void>>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const month = url.slice(url.lastIndexOf("/") + 1);
      requested.push(month);
      await held.get(month);
      return Response.json({ id: month, version: 1, deleted: false, body: { revision: 1, entries: entriesByMonth[month] ?? [] } });
    }),
  );
  return { requested, held };
}

test("지난달에 사서 이번 달에 판 거래는 지난달 매수에 저장한 메모가 이번 달만 봐도 보인다", async () => {
  const { requested } = stubMonthDocuments({ "2026-11": [await storedNote("2026-11-30", "N1", "지난달 매수 메모")] });
  const trades = buildRoundTrips([NOVEMBER_BUY, DECEMBER_SELL], WEEKDAY_CALENDAR);
  const view = renderNotes(trades);
  await waitFor(() => expect(view.result.current.notes[trades[0]!.id]?.memo).toBe("지난달 매수 메모"));
  expect([...requested].sort()).toEqual(["2026-11", "2026-12"]);
});

test("기간에 판 거래를 모두 같은 달에 샀으면 기간의 달 문서만 받는다", async () => {
  const { requested } = stubMonthDocuments({ "2026-12": [await storedNote("2026-12-22", "B1", "이번 달 메모")] });
  const soldBeforeRange = buildRoundTrips([
    { day: "2026-10-30", executions: [execution("O1", "buy", 10, "09:10:00")] },
    { day: "2026-11-02", executions: [execution("O2", "sell", 10, "10:00:00")] },
  ], WEEKDAY_CALENDAR);
  const view = renderNotes([...soldBeforeRange, ...fullTrades]);
  await waitFor(() => expect(view.result.current.notes[fullTrades[0]!.id]?.memo).toBe("이번 달 메모"));
  expect(requested).toEqual(["2026-12"]);
});

test("지난달 문서를 더 받는 동안 이미 보이던 이번 달 메모는 그대로 보인다", async () => {
  const { requested, held } = stubMonthDocuments({
    "2026-11": [await storedNote("2026-11-30", "N1", "지난달 매수 메모")],
    "2026-12": [await storedNote("2026-12-22", "B1", "이번 달 메모")],
  });
  let releaseNovember = () => {};
  held.set("2026-11", new Promise((resolve) => { releaseNovember = resolve; }));
  const decemberId = fullTrades[0]!.id;
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[decemberId]?.memo).toBe("이번 달 메모"));

  const [novemberTrade] = buildRoundTrips([NOVEMBER_BUY, DECEMBER_SELL], WEEKDAY_CALENDAR);
  view.rerender({ trades: [novemberTrade!, ...fullTrades] });
  await waitFor(() => expect(requested).toContain("2026-11"));
  expect(view.result.current.notes[decemberId]?.memo).toBe("이번 달 메모");

  releaseNovember();
  await waitFor(() => expect(view.result.current.notes[novemberTrade!.id]?.memo).toBe("지난달 매수 메모"));
  expect(view.result.current.notes[decemberId]?.memo).toBe("이번 달 메모");
});

const DECEMBER_TRADE = fullTrades[0]!;
const reads = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method !== "PUT").map(([url]) => String(url));

async function openWithMemo(memo: string) {
  stored = [await storedNote("2026-12-22", "B1", memo)];
  version = 1;
  const view = renderNotes(fullTrades);
  await waitFor(() => expect(view.result.current.notes[DECEMBER_TRADE.id]?.memo).toBe(memo));
  return view;
}

async function saveElsewhere(memo: string, tags: string[] = []): Promise<void> {
  stored = [{ ...(await storedNote("2026-12-22", "B1", memo)), tags }];
  version += 1;
}

test("다른 탭에서 고친 메모와 태그가 돌아온 탭에 달마다 한 번의 요청으로 보인다", async () => {
  const view = await openWithMemo("처음 메모");
  const opened = reads().length;
  leaveTab();
  await saveElsewhere("다른 탭 메모", ["돌파"]);
  returnToTab();
  await waitFor(() => expect(view.result.current.notes[DECEMBER_TRADE.id]).toEqual({ memo: "다른 탭 메모", tags: ["돌파"] }));
  expect(reads().slice(opened)).toEqual(["/v1/documents/journal/2026-12"]);
});

test("저장을 기다리는 메모는 돌아와서 다시 읽은 값이 덮지 않고 그대로 저장된다", async () => {
  const view = await openWithMemo("처음 메모");
  const opened = reads().length;
  leaveTab();
  await saveElsewhere("다른 탭 메모");
  act(() => view.result.current.saveMemo(DECEMBER_TRADE, "기다리는 메모", []));
  returnToTab();
  await waitFor(() => expect(reads().length).toBeGreaterThan(opened));
  expect(view.result.current.notes[DECEMBER_TRADE.id]?.memo).toBe("기다리는 메모");
  await waitFor(() => expect(view.result.current.saveStateOf(DECEMBER_TRADE.id).status).toBe("saved"));
  expect(stored).toMatchObject([{ memo: "기다리는 메모" }]);
  expect(view.result.current.notes[DECEMBER_TRADE.id]?.memo).toBe("기다리는 메모");
});

test("저장에 실패한 메모는 오류와 함께 남고 돌아와도 다시 읽은 값이 덮지 않는다", async () => {
  const view = await openWithMemo("처음 메모");
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    init?.method === "PUT" ? Response.json({ code: "internal", message: "저장소 오류" }, { status: 500 }) : answer(url, init));
  act(() => view.result.current.saveMemo(DECEMBER_TRADE, "실패한 메모", []));
  await waitFor(() => expect(view.result.current.saveStateOf(DECEMBER_TRADE.id)).toEqual({ status: "error", error: "저장소 오류" }));
  const opened = reads().length;
  leaveTab();
  await saveElsewhere("다른 탭 메모");
  returnToTab();
  await waitFor(() => expect(reads().length).toBe(opened + 1));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(view.result.current.notes[DECEMBER_TRADE.id]?.memo).toBe("실패한 메모");
  expect(view.result.current.saveStateOf(DECEMBER_TRADE.id).status).toBe("error");

  vi.mocked(fetch).mockImplementation(answer);
  act(() => view.result.current.saveMemo(DECEMBER_TRADE, "다시 쓴 메모", []));
  await waitFor(() => expect(view.result.current.saveStateOf(DECEMBER_TRADE.id).status).toBe("saved"));
  expect(stored).toMatchObject([{ memo: "다시 쓴 메모" }]);
});

test("돌아올 때 떠난 읽기가 저장보다 늦게 끝나도 저장한 메모를 옛 값으로 되돌리지 않는다", async () => {
  const view = await openWithMemo("처음 메모");
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let release = () => {};
  let holding = true;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const response = await answer(url, init);
    if (holding && init?.method !== "PUT") {
      holding = false;
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return response;
  });
  leaveTab();
  returnToTab();
  await waitFor(() => expect(holding).toBe(false));
  act(() => view.result.current.saveMemo(DECEMBER_TRADE, "방금 저장한 메모", []));
  await waitFor(() => expect(view.result.current.saveStateOf(DECEMBER_TRADE.id).status).toBe("saved"));
  release();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(view.result.current.notes[DECEMBER_TRADE.id]?.memo).toBe("방금 저장한 메모");
});

test("메모를 읽지 않는 화면이나 로그인 전이라 거절된 화면은 돌아와도 요청하지 않는다", async () => {
  renderNotes(fullTrades, false);
  leaveTab();
  returnToTab();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(fetch).not.toHaveBeenCalled();

  vi.mocked(fetch).mockImplementation(async () => Response.json({ code: "unauthorized", message: "로그인이 필요합니다" }, { status: 401 }));
  renderNotes(fullTrades);
  await waitFor(() => expect(reads()).toHaveLength(1));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  leaveTab();
  returnToTab();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(reads()).toHaveLength(1);
});
