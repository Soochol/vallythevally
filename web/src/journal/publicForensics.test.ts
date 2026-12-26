import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { fetchEntryContexts } from "./journalQueries";
import { fetchExecutionForensics, fetchTradingExecutionHistory } from "./tradingApi";
import * as ordersStart from "../orders/start";
import { useServerModeStore } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import { combineDayExecutionsWithForensics } from "../features/journal-page/journalNotes";
import { createForensicsClient, type ForensicsClient, type ForensicsWorkerLike } from "./forensicsClient";
import type { ForensicsDayInput, FromForensicsWorker, ToForensicsWorker } from "./forensicsProtocol";
import { applyJournalDraft, saveJournalEntry } from "./journalDocuments";
import { computePublicExecutionForensicsWith, createDefaultMarketFetcher, gatherForensicsDayInput, normalizeProgramRows } from "./publicForensics";
import "./publicHistory";

afterEach(() => {
  useServerModeStore.setState({ kind: "local" });
  useAccountStore.setState({ status: null });
  vi.restoreAllMocks();
});

const SAMPLE_FILLS: readonly TradingExecution[] = [
  { orderNo: "B1", code: "005930", name: "삼성전자", side: "buy", quantity: 20, price: 70_000, time: "09:05:00", venue: "krx" },
  { orderNo: "S1", code: "005930", name: "삼성전자", side: "sell", quantity: 20, price: 72_000, time: "09:22:00", venue: "krx" },
];

describe("publicForensics gatherer & worker client", () => {
  test("shares React Query cache per symbol+day and caps concurrency at 4", async () => {
    const queryClient = new QueryClient();
    const fills: TradingExecution[] = ["005930", "000660", "035420", "005380", "051910", "068270"].map((code, idx) => ({
      orderNo: `O${idx}`,
      code,
      name: code,
      side: "buy",
      quantity: 1,
      price: 10_000,
      time: "09:05:00",
      venue: "krx",
    }));

    let inFlight = 0;
    let peakInFlight = 0;
    let barsCalls = 0;
    const dayStart = Math.floor(Date.parse("2026-11-06T09:00:00+09:00") / 1000);

    const fetcher = {
      async fetchBars() {
        barsCalls += 1;
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return [{ t: dayStart + 300, o: 10_000, h: 10_200, l: 9_900, c: 10_100, v: 500 }];
      },
      async fetchProgram() {
        return [];
      },
      async fetchMicro() {
        return [];
      },
    };

    const first = await gatherForensicsDayInput({ fetcher, queryClient }, "acc-1", "20261106", fills);
    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(barsCalls).toBe(6);
    expect(first.symbols["005930"]?.bars).toHaveLength(1);

    await gatherForensicsDayInput({ fetcher, queryClient }, "acc-1", "20261106", fills);
    expect(barsCalls).toBe(6);
  });

  test("degrades gracefully when shared-reads has no data for the day", async () => {
    const fetcher = {
      fetchBars: async () => {
        throw new Error("not found");
      },
      fetchProgram: async () => {
        throw new Error("not found");
      },
      fetchMicro: async () => {
        throw new Error("not found");
      },
    };
    const captured: string[] = [];
    const client: ForensicsClient = {
      compute: vi.fn(async (input: ForensicsDayInput) => {
        captured.push(JSON.stringify(input));
        return {
          date: input.date,
          account: input.account,
          items: input.fills.map((fill) => ({
            orderNo: fill.orderNo,
            code: fill.code,
            name: fill.name,
            side: fill.side,
            time: fill.time,
            fillAt: 0,
            price: fill.price,
            quantity: fill.quantity,
            collected: false,
            diagnosis: "neutral" as const,
            mfePct: null,
            maePct: null,
            slippageTicks: null,
            preEntryCancelRatePct: null,
            programDeltaMillionWon: null,
            whaleNetDeltaMillionWon: null,
            summary: "",
          })),
        } satisfies ExecutionForensics;
      }),
      dispose: vi.fn(),
    };

    const result = await computePublicExecutionForensicsWith({ fetcher, client }, "acc-1", "20261106", SAMPLE_FILLS);
    expect(result.items).toHaveLength(2);
    expect(result.items.every((item) => !item.collected)).toBe(true);
    expect(JSON.parse(captured[0]!).symbols["005930"]).toEqual({ bars: [], program: [], microEvents: [] });
  });

  test("supersedes stale worker calculation when a new date starts", async () => {
    const posted: ToForensicsWorker[] = [];
    let workerRef: ForensicsWorkerLike | null = null;
    const client = createForensicsClient(() => {
      const worker: ForensicsWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          posted.push(msg);
        },
        terminate() {},
      };
      workerRef = worker;
      return worker;
    });

    const first = client.compute({ date: "20261105", account: "a", fills: [], symbols: {} });
    const second = client.compute({ date: "20261106", account: "a", fills: [], symbols: {} });

    await expect(first).rejects.toThrow("Aborted");

    const doneMsg: FromForensicsWorker = {
      type: "done",
      id: posted[1]!.id,
      result: { date: "20261106", account: "a", items: [] },
    };
    workerRef!.onmessage?.({ data: doneMsg } as MessageEvent<FromForensicsWorker>);
    await expect(second).resolves.toEqual({ date: "20261106", account: "a", items: [] });
  });
});

describe("journalDocuments persistence", () => {
  test("writes opaque accountRef without prices or quantities and retries 409 once", async () => {
    const seenBodies: unknown[] = [];
    let putCalls = 0;
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        if (putCalls === 0) return new Response(JSON.stringify({ code: "document_not_found" }), { status: 404 });
        return Response.json({
          kind: "journal",
          id: "2026-11",
          version: 1,
          deleted: false,
          body: { revision: 10, entries: [] },
        });
      }
      putCalls += 1;
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      seenBodies.push(parsed);
      if (putCalls === 1) {
        return new Response(JSON.stringify({ code: "version_conflict" }), { status: 409 });
      }
      return Response.json({
        kind: "journal",
        id: "2026-11",
        version: 2,
        deleted: false,
        body: parsed.body,
      });
    }) as unknown as typeof fetch;

    const saved = await saveJournalEntry(
      {
        accountRef: "kiwoom:5000000100",
        day: "2026-11-06",
        orderNo: "B1",
        code: "005930",
        memo: "돌파 진입",
        tags: ["돌파매매"],
      },
      mockFetch,
      () => 1_762_400_000_000,
    );

    expect(putCalls).toBe(2);
    expect(saved.version).toBe(2);
    expect(seenBodies[0]).toMatchObject({ readVersion: 0 });
    expect(seenBodies[1]).toMatchObject({ readVersion: 1 });
    const payload = JSON.stringify(seenBodies[1]);
    expect(payload).not.toContain("5000000100");
    expect(payload).not.toContain("price");
    expect(payload).not.toContain("quantity");
    expect(saved.body.entries[0]?.accountRef).toMatch(/^acc_[0-9a-f]{24}$/);
  });
});

describe("trading.ts mode branching", () => {
  test("never calls removed /api/trading/executions server routes in local or public mode", async () => {
    const requestedPaths: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedPaths.push(new URL(url, "http://localhost").pathname);
      if (url.includes("/v1/documents/journal/")) {
        return new Response(JSON.stringify({ code: "document_not_found" }), { status: 404 });
      }
      return Response.json({});
    });

    useServerModeStore.setState({ kind: "local" });
    await expect(fetchTradingExecutionHistory("acc", ["2026-11-06", "2026-11-06"])).rejects.toMatchObject({ reason: "not_connected" });
    await expect(fetchExecutionForensics("acc", "20261106")).resolves.toEqual({ date: "20261106", account: "acc", items: [] });
    await expect(fetchEntryContexts("acc", ["2026-11-06", "2026-11-06"])).resolves.toEqual({ accountRef: "acc", from: "2026-11-06", to: "2026-11-06", items: [], pendingDays: 0 });
    expect(requestedPaths).toEqual([]);

    requestedPaths.length = 0;
    useServerModeStore.setState({ kind: "public" });
    useAccountStore.setState({ status: { state: "signed_in", provider: "google", accountId: "", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } } });
    vi.spyOn(ordersStart, "ordersRuntime").mockReturnValue({
      orders: {
        executionHistory: async () => ({
          history: { accountRef: "kiwoom:5000000100", today: "2026-11-09", from: "2026-11-09", to: "2026-11-09", days: [], pendingDays: 0 },
          past: { kind: "full" },
        }),
      },
    } as unknown as ReturnType<typeof ordersStart.ordersRuntime>);

    await fetchTradingExecutionHistory("kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    await fetchExecutionForensics("kiwoom:5000000100", "20261109", undefined, []);
    await fetchEntryContexts("kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);

    expect(requestedPaths.filter((p) => p.startsWith("/api/trading/executions"))).toEqual([]);
    expect(requestedPaths).toContain("/v1/documents/journal/2026-11");
  });
});

describe("Step A regression tests (F1, F3, F14, F19)", () => {
  test("F1: defaultMarketFetcher sends YYYY-MM-DD to /api/bars/jump, paginates full day, uses /api/bars for today, and does not cache transient failures", async () => {
    const startSec = Math.floor(Date.parse("2026-11-06T09:00:00+09:00") / 1000);
    const seenUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/bars/jump") {
        expect(parsed.searchParams.get("date")).toBe("2026-11-06");
        expect(parsed.searchParams.get("limit")).toBe("1000");
        if (parsed.searchParams.get("before") === null) {
          return Response.json({
            symbol: "005930",
            venue: "combined",
            period: "1m",
            date: "2026-11-06",
            bars: [{ t: startSec + 600, o: 71_000, h: 71_100, l: 70_900, c: 71_000, v: 100 }],
            nextBefore: startSec + 600,
            unadjustedDays: [],
          });
        }
        return Response.json({
          symbol: "005930",
          venue: "combined",
          period: "1m",
          date: "2026-11-06",
          bars: [{ t: startSec + 300, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 100 }],
          nextBefore: null,
          unadjustedDays: [],
        });
      }
      if (parsed.pathname === "/api/bars") {
        return Response.json({
          symbol: "005930",
          venue: "combined",
          period: "1m",
          bars: [{ t: startSec + 86_400 + 300, o: 72_000, h: 72_100, l: 71_900, c: 72_000, v: 50 }],
          current: null,
          nextBefore: null,
          seq: null,
        });
      }
      return Response.json({ code: "005930", name: "삼성전자", kind: "etf", market: "kospi", nxtEnabled: false });
    });

    const fetcher = createDefaultMarketFetcher(() => "2026-11-07");
    const pastBars = await fetcher.fetchBars("005930", "2026-11-06");
    expect(pastBars).toHaveLength(2);
    expect(seenUrls.filter((u) => u.includes("/api/bars/jump"))).toHaveLength(2);

    const todayBars = await fetcher.fetchBars("005930", "2026-11-07");
    expect(todayBars).toHaveLength(1);
    expect(seenUrls.some((u) => u.startsWith("/api/bars?"))).toBe(true);

    const queryClient = new QueryClient();
    let barAttempts = 0;
    const flakyFetcher = {
      async fetchBars() {
        barAttempts += 1;
        if (barAttempts === 1) throw new Error("503 temporary outage");
        return [{ t: startSec + 300, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 10 }];
      },
      async fetchProgram() {
        return [];
      },
      async fetchMicro() {
        return [];
      },
      async fetchSymbolKind() {
        return "etf" as const;
      },
    };

    const failedOnce = await gatherForensicsDayInput({ fetcher: flakyFetcher, queryClient }, "acc-1", "2026-11-06", SAMPLE_FILLS);
    expect(failedOnce.symbols["005930"]?.bars).toEqual([]);
    expect(failedOnce.symbols["005930"]?.kind).toBe("etf");

    const recovered = await gatherForensicsDayInput({ fetcher: flakyFetcher, queryClient }, "acc-1", "2026-11-06", SAMPLE_FILLS);
    expect(barAttempts).toBe(2);
    expect(recovered.symbols["005930"]?.bars).toHaveLength(1);

    const rows = normalizeProgramRows(
      [
        { t: startSec + 60, netBuyAmountMillionWon: Number.NaN, netBuyQty: 0, buyAmountMillionWon: 0, sellAmountMillionWon: 0, programSharePct: null },
        { t: startSec + 120, netBuyAmountMillionWon: 500, netBuyQty: 10, buyAmountMillionWon: 500, sellAmountMillionWon: 0, programSharePct: null },
        { t: startSec + 180, netBuyAmountMillionWon: 620, netBuyQty: 12, buyAmountMillionWon: 620, sellAmountMillionWon: 0, programSharePct: null },
      ],
      startSec - 9 * 3600,
      startSec + 15 * 3600,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.netBuyAmountChangeMillionWon).toBe(0);
    expect(rows[1]?.netBuyAmountChangeMillionWon).toBe(120);
  });

  test("F3: applyJournalDraft preserves existing entry.chart and saveJournalEntry failure causes no unhandled rejection", async () => {
    const existing = {
      revision: 1,
      entries: [
        {
          accountRef: "acc_1234",
          day: "2026-11-06",
          orderNo: "B1",
          code: "005930",
          memo: "초기 메모",
          tags: ["돌파"],
          chart: { period: "5m", indicators: ["vwap"] },
        },
      ],
    };
    const updated = applyJournalDraft(
      existing,
      { accountRef: "acc_1234", day: "2026-11-06", orderNo: "B1", code: "005930", memo: "수정 메모", tags: ["돌파", "눌림"] },
      2_000,
    );
    expect(updated.entries[0]?.chart).toEqual({ period: "5m", indicators: ["vwap"] });
    expect(updated.entries[0]?.memo).toBe("수정 메모");

    await expect(
      saveJournalEntry(
        { accountRef: "kiwoom:5000000100", day: "2026-11-06", orderNo: "B1", memo: "실패 테스트", tags: [] },
        async () => new Response(JSON.stringify({ code: "internal", message: "저장 실패" }), { status: 500 }),
      ),
    ).rejects.toThrow("저장 실패");
    const recovered = await saveJournalEntry(
      { accountRef: "kiwoom:5000000100", day: "2026-11-06", orderNo: "B1", memo: "재시도 성공", tags: [] },
      async (_input, init) => {
        if (init?.method === "PUT") {
          return Response.json({
            id: "2026-11",
            version: 1,
            deleted: false,
            body: JSON.parse(String(init.body)).body,
          });
        }
        return new Response(JSON.stringify({ code: "document_not_found" }), { status: 404 });
      },
    );
    expect(recovered.body.entries[0]?.memo).toBe("재시도 성공");
  });

  test("F14: forensics client recovers after fatal worker error on next compute", async () => {
    let createdCount = 0;
    let activeWorker: ForensicsWorkerLike | null = null;
    const client = createForensicsClient(() => {
      createdCount += 1;
      const w: ForensicsWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          if (createdCount === 1) {
            queueMicrotask(() => w.onmessage?.({ data: { type: "fatal", message: "wasm load failed" } } as unknown as MessageEvent<FromForensicsWorker>));
          } else {
            queueMicrotask(() =>
              w.onmessage?.({
                data: { type: "done", id: msg.id, result: { date: "20261106", account: null, items: [] } },
              } as unknown as MessageEvent<FromForensicsWorker>),
            );
          }
        },
        terminate: vi.fn(),
      };
      activeWorker = w;
      return w;
    });

    await expect(client.compute({ date: "20261106", account: null, fills: [], symbols: {} })).rejects.toThrow("wasm load failed");
    const recovered = await client.compute({ date: "20261106", account: null, fills: [], symbols: {} });
    expect(recovered.date).toBe("20261106");
    expect(createdCount).toBe(2);
    expect(activeWorker).not.toBeNull();
    client.dispose();
  });

  test("F19: combineDayExecutionsWithForensics keeps split fills sharing orderNo distinct", () => {
    const days = new Map<string, readonly TradingExecution[]>([
      [
        "2026-11-06",
        [
          { orderNo: "ORD-1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx" },
          { orderNo: "ORD-1", code: "005930", name: "삼성전자", side: "buy", quantity: 15, price: 70_200, time: "09:05:12", venue: "krx" },
        ],
      ],
    ]);
    const forensics = [
      {
        orderNo: "ORD-1",
        code: "005930",
        name: "삼성전자",
        side: "buy" as const,
        time: "09:05:00",
        fillAt: 100,
        price: 70_000,
        quantity: 10,
        collected: true,
        diagnosis: "neutral" as const,
        mfePct: 1.5,
        maePct: -0.2,
        slippageTicks: 0,
        preEntryCancelRatePct: 0,
        programDeltaMillionWon: 0,
        whaleNetDeltaMillionWon: 0,
        summary: "",
      },
      {
        orderNo: "ORD-1",
        code: "005930",
        name: "삼성전자",
        side: "buy" as const,
        time: "09:05:12",
        fillAt: 112,
        price: 70_200,
        quantity: 15,
        collected: true,
        diagnosis: "neutral" as const,
        mfePct: 0.8,
        maePct: -0.6,
        slippageTicks: 1,
        preEntryCancelRatePct: 0,
        programDeltaMillionWon: 0,
        whaleNetDeltaMillionWon: 0,
        summary: "",
      },
    ];
    const combined = combineDayExecutionsWithForensics(days, "20261106", forensics);
    expect(combined[0]?.executions.map((e) => e.mfePct)).toEqual([1.5, 0.8]);
    expect(combined[0]?.executions.map((e) => e.maePct)).toEqual([-0.2, -0.6]);
  });
});
