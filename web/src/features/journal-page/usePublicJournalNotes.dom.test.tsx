// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JournalEntry } from "../../api/generated/contract/JournalEntry";
import type { JournalMonth } from "../../api/generated/contract/JournalMonth";
import { opaqueAccountRef } from "../../journal/opaqueAccount";
import { resetDomAfterEach } from "../../test/domSetup";
import { buildRoundTrips } from "./journalEngine";
import type { StoredDayExecutions } from "./journalTypes";
import { usePublicJournalNotes } from "./usePublicJournalNotes";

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

const partialTrades = buildRoundTrips([RECENT_DAY]);
const fullTrades = buildRoundTrips([EARLIER_DAY, RECENT_DAY]);

async function storedNote(day: string, orderNo: string, memo: string): Promise<JournalEntry> {
  return { accountRef: await opaqueAccountRef(ACCOUNT), day, orderNo, code: "005930", memo, tags: [] };
}

function renderNotes(initialTrades: typeof fullTrades) {
  const client = new QueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ trades }) => usePublicJournalNotes(true, ACCOUNT, RANGE, trades), {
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
  await waitFor(() => expect(view.result.current.saveState.status).toBe("saved"));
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
  await waitFor(() => expect(view.result.current.saveState.status).toBe("saved"));
  expect(stored).toHaveLength(1);

  act(() => view.result.current.saveMemo(full!, "", []));
  await waitFor(() => expect(stored).toEqual([]));
  await waitFor(() => expect(view.result.current.notes[full!.id]).toBeUndefined());
});
