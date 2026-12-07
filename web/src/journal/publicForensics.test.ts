import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { TradingExecution } from "../api/generated/TradingExecution";
import { fetchEntryContexts, fetchExecutionForensics, fetchTradingExecutionHistory } from "../api/trading";
import * as gatewayStart from "../gateway/start";
import { useServerModeStore } from "../public-mode/serverMode";
import { createForensicsClient, type ForensicsClient, type ForensicsWorkerLike } from "./forensicsClient";
import type { ForensicsDayInput, FromForensicsWorker, ToForensicsWorker } from "./forensicsProtocol";
import { saveJournalEntry } from "./journalDocuments";
import { computePublicExecutionForensicsWith, gatherForensicsDayInput } from "./publicForensics";

afterEach(() => {
  useServerModeStore.setState({ kind: "local" });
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
  test("calls operator server routes in local mode and never calls them in public mode", async () => {
    const requestedPaths: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedPaths.push(new URL(url, "http://localhost").pathname);
      if (url.includes("/v1/documents/journal/")) {
        return new Response(JSON.stringify({ code: "document_not_found" }), { status: 404 });
      }
      return Response.json({ accountRef: "acc", today: "2026-11-09", from: "2026-11-06", to: "2026-11-06", days: [], pendingDays: 0, date: "20261106", account: "acc", items: [] });
    });

    useServerModeStore.setState({ kind: "local" });
    await fetchTradingExecutionHistory("acc", ["2026-11-06", "2026-11-06"]);
    await fetchExecutionForensics("acc", "20261106");
    await fetchEntryContexts("acc", ["2026-11-06", "2026-11-06"]);
    expect(requestedPaths).toEqual([
      "/api/trading/executions/history",
      "/api/trading/executions/forensics",
      "/api/trading/executions/context",
    ]);

    requestedPaths.length = 0;
    useServerModeStore.setState({ kind: "public" });
    vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
      orders: {
        executionHistory: async () => ({
          accountRef: "kiwoom:5000000100",
          today: "2026-11-09",
          from: "2026-11-09",
          to: "2026-11-09",
          days: [],
          pendingDays: 0,
        }),
      },
    } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);

    await fetchTradingExecutionHistory("kiwoom:5000000100", ["2026-11-09", "2026-11-09"]);
    await fetchExecutionForensics("kiwoom:5000000100", "20261109", undefined, []);
    await fetchEntryContexts("kiwoom:5000000100", ["2026-11-06", "2026-11-06"]);

    expect(requestedPaths.filter((p) => p.startsWith("/api/trading/executions"))).toEqual([]);
    expect(requestedPaths).toContain("/v1/documents/journal/2026-11");
  });
});
