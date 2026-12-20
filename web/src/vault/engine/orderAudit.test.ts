import { describe, expect, test } from "vitest";
import CONTRACT_AUDIT from "../../../../crates/contract/src/audit.rs?raw";
import CONTRACT_ORDERS from "../../../../crates/contract/src/orders_user.rs?raw";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import { BatchAnswerMismatch, confirmByUser, HttpOrderAudit, intentVerdictOf, isAuditResult, isLedgerSnapshot, LEDGER_PART_ATTEMPTS, LEDGER_RESULT_KEYS_MAX, ledgerPath, resultText, resultVerdictOf, userResolutionResult, type ResultVerdict } from "./orderAudit";
import { answerLedgerHttp, FakeLedgerServer, type FakeHttpPath } from "./orderAuditFake";
import { ORDER_WINDOW_MS } from "./orderLedger";
import { INTENT_TIMEOUT_MS, MARK_TIMEOUT_MS } from "./orderBudget";
import { FakeClock } from "./testkit";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const PLACE: OrderCommand = { type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 };
const KEY = "order-key-0000000001";
const LEDGER: OrderLedgerSnapshot = { version: 7, open: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 5, sendStarted: false, unknownReported: false }], claimed: ["0000005"] };
const ORDER: SignedOrder = { deviceKey: "D".repeat(43), command: PLACE, idempotencyKey: KEY, signedAtMs: 1_700_000_000_000, signature: "S".repeat(86) };
const resolution = (orderNo?: string, signedAtMs = 1): SignedOrderResolution => ({ deviceKey: "D".repeat(43), idempotencyKey: KEY, ...(orderNo === undefined ? {} : { orderNo }), signedAtMs, signature: "S".repeat(86) });

interface Seen {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function http(replies: readonly { status: number; body?: unknown }[]) {
  const clock = new FakeClock();
  const seen: Seen[] = [];
  let index = 0;
  const audit = new HttpOrderAudit({
    baseUrl: "https://api.example/",
    fetch: async (url, init) => {
      seen.push({ url, init });
      const reply = replies[Math.min(index++, replies.length - 1)]!;
      return { status: reply.status, text: async () => (reply.body === undefined ? "" : JSON.stringify(reply.body)) };
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { audit, seen, clock };
}

describe("intent verdicts", () => {
  test("a recorded intent carries the ledger and asks for it with the ledger flag", async () => {
    const { audit, seen, clock } = http([{ status: 200, body: { state: "recorded", ledger: LEDGER } }]);
    expect(await audit.intent({ order: ORDER, origin: "web" })).toEqual({ kind: "recorded", ledger: LEDGER });
    expect(seen[0]!.url).toBe("https://api.example/v1/orders/intent?ledger=1");
    expect(seen[0]!.init?.method).toBe("POST");
    expect(seen[0]!.init?.credentials).toBe("include");
    expect(clock.pending).toBe(0);
  });

  test("a duplicate of a closed intent hands back the server's result", () => {
    const result = { result: "accepted", orderNo: "0000222" } as const;
    expect(intentVerdictOf({ status: 200, body: { state: "duplicate", ledger: LEDGER, result } })).toEqual({ kind: "duplicate", ledger: LEDGER, result });
    expect(intentVerdictOf({ status: 200, body: { state: "duplicate", ledger: LEDGER } })).toEqual({ kind: "duplicate", ledger: LEDGER, result: null });
  });

  test("a fenced refusal carries the ledger so the cache heals from the answer (F70)", () => {
    expect(intentVerdictOf({ status: 409, body: { code: "unknown_pending", message: "m", ledger: LEDGER } })).toEqual({ kind: "refused", code: "unknown_pending", ledger: LEDGER });
    expect(intentVerdictOf({ status: 409, body: { code: "idempotency_conflict", message: "m", ledger: LEDGER } })).toEqual({ kind: "refused", code: "idempotency_conflict", ledger: LEDGER });
    expect(intentVerdictOf({ status: 401, body: { code: "stale_signature", message: "m" } })).toEqual({ kind: "refused", code: "stale_signature", ledger: null });
    expect(intentVerdictOf({ status: 409, body: { code: "device_key_required", message: "m" } })).toEqual({ kind: "refused", code: "bad_signature", ledger: null });
  });

  test("anything the server did not decide counts as not sent", () => {
    expect(intentVerdictOf({ status: 0, body: null })).toEqual({ kind: "unreachable" });
    expect(intentVerdictOf({ status: 500, body: { code: "internal", message: "m" } })).toEqual({ kind: "unreachable" });
    expect(intentVerdictOf({ status: 200, body: { state: "recorded" } })).toEqual({ kind: "unreachable" });
    expect(intentVerdictOf({ status: 200, body: { state: "recorded", ledger: { version: -1, open: [] } } })).toEqual({ kind: "unreachable" });
  });

  test("an intent that outlives its single budget is abandoned, not retried", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const audit = new HttpOrderAudit({
      baseUrl: "",
      fetch: (_url, init) => {
        calls += 1;
        return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const verdict = audit.intent({ order: ORDER, origin: "web" });
    clock.advance(INTENT_TIMEOUT_MS);
    expect(await verdict).toEqual({ kind: "unreachable" });
    expect(calls).toBe(1);
  });
});

describe("result verdicts", () => {
  test("each answer maps to one verdict", () => {
    const accepted = { result: "accepted", orderNo: "0000222" } as const;
    expect(resultVerdictOf({ status: 200, body: { result: accepted, ledger: LEDGER } })).toEqual({ kind: "recorded", result: accepted, ledger: LEDGER });
    expect(resultVerdictOf({ status: 409, body: { code: "result_conflict", message: "m", ledger: LEDGER, result: accepted } })).toEqual({ kind: "conflict", result: accepted, ledger: LEDGER });
    expect(resultVerdictOf({ status: 404, body: { code: "order_intent_not_found", message: "m" } })).toEqual({ kind: "gone" });
    expect(resultVerdictOf({ status: 401, body: { code: "stale_signature", message: "m" } })).toEqual({ kind: "resign", code: "stale_signature" });
    expect(resultVerdictOf({ status: 409, body: { code: "device_key_required", message: "m" } })).toEqual({ kind: "resign", code: "device_key_required" });
    expect(resultVerdictOf({ status: 404, body: { code: "not_found", message: "m" } })).toEqual({ kind: "retry" });
    expect(resultVerdictOf({ status: 503, body: null })).toEqual({ kind: "retry" });
    expect(resultVerdictOf({ status: 0, body: null })).toEqual({ kind: "retry" });
  });

  test("results are posted with the ledger flag", async () => {
    const { audit, seen } = http([{ status: 200, body: { result: { result: "unknown" }, ledger: LEDGER } }]);
    await audit.result({ idempotencyKey: KEY, result: { result: "unknown" } });
    expect(seen[0]!.url).toBe("https://api.example/v1/orders/result?ledger=1");
  });

  test("results compare by value, not by object identity (F77)", () => {
    expect(resultText({ result: "resolved", orderNo: "1", by: "probe" })).toBe(resultText(JSON.parse(JSON.stringify({ by: "probe", orderNo: "1", result: "resolved" }))));
    expect(resultText({ result: "resolved", by: "probe" })).not.toBe(resultText({ result: "resolved", by: "user" }));
  });
});

describe("batch answers", () => {
  const SECOND = "order-key-0000000002";
  const second = { order: { ...ORDER, idempotencyKey: SECOND }, origin: "web" } as const;
  const first = { order: ORDER, origin: "web" } as const;

  test("each intent item is read as the generated item type, not turned into a status", async () => {
    const items = [{ idempotencyKey: KEY, state: "duplicate", result: { result: "accepted", orderNo: "0000009" } }, { idempotencyKey: SECOND, code: "stale_signature" }];
    const { audit } = http([{ status: 200, body: { items, ledger: LEDGER } }]);
    expect(await audit.intents([first, second])).toEqual([
      { kind: "duplicate", ledger: LEDGER, result: { result: "accepted", orderNo: "0000009" } },
      { kind: "refused", code: "stale_signature", ledger: LEDGER },
    ]);
  });

  test("each result item is read as the generated item type", async () => {
    const accepted: OrderAuditResult = { result: "accepted", orderNo: "0000009" };
    const items = [{ idempotencyKey: KEY, result: accepted }, { idempotencyKey: SECOND, code: "result_conflict", result: accepted }];
    const { audit } = http([{ status: 200, body: { items, ledger: LEDGER } }]);
    expect(await audit.results([{ idempotencyKey: KEY, result: accepted }, { idempotencyKey: SECOND, result: { result: "unknown" } }])).toEqual([
      { kind: "recorded", result: accepted, ledger: LEDGER },
      { kind: "conflict", result: accepted, ledger: LEDGER },
    ]);
  });

  test("an answer with a different number of items than asked is a failure, never a partial answer", async () => {
    const { audit } = http([{ status: 200, body: { items: [{ idempotencyKey: KEY, state: "recorded" }], ledger: LEDGER } }]);
    await expect(audit.intents([first, second])).rejects.toEqual(new BatchAnswerMismatch(2, 1));
    await expect(audit.results([{ idempotencyKey: KEY, result: { result: "unknown" } }, { idempotencyKey: SECOND, result: { result: "unknown" } }])).rejects.toBeInstanceOf(BatchAnswerMismatch);
  });

  test("a batch the server did not answer with 200 gives every item the answer's own verdict", async () => {
    const { audit } = http([{ status: 503 }]);
    expect((await audit.intents([first, second])).map((verdict) => verdict.kind)).toEqual(["unreachable", "unreachable"]);
    expect((await audit.results([{ idempotencyKey: KEY, result: { result: "unknown" } }])).map((verdict) => verdict.kind)).toEqual(["retry"]);
  });
});

describe("ledger reads", () => {
  test("the order window matches the server's", () => {
    const hours = /pub const UNRESOLVED_ORDER_WINDOW_MS: i64 = (\d+) \* 3_600_000;/.exec(CONTRACT_AUDIT);
    expect(Number(hours?.[1]) * 3_600_000).toBe(ORDER_WINDOW_MS);
  });

  test("the asked keys are capped at the server's limit", () => {
    const limit = /pub const ORDER_LEDGER_RESULT_KEYS_MAX: usize = (\d+);/.exec(CONTRACT_ORDERS);
    expect(Number(limit?.[1])).toBe(LEDGER_RESULT_KEYS_MAX);
    const keys = Array.from({ length: LEDGER_RESULT_KEYS_MAX + 5 }, (_, i) => `k${i}`);
    expect(ledgerPath(keys).split("=")[1]!.split(",")).toHaveLength(keys.length);
    expect(ledgerPath()).toBe("/v1/orders/ledger");
    expect(ledgerPath(["a b", "a b"])).toBe("/v1/orders/ledger?results=a%20b");
  });

  const splitAudit = (versionOf: (read: number) => number) => {
    const clock = new FakeClock();
    const seen: string[] = [];
    const audit = new HttpOrderAudit({
      baseUrl: "https://api.example",
      fetch: async (url) => {
        seen.push(url);
        const asked = new URL(url).searchParams.get("results")?.split(",") ?? [];
        const version = versionOf(seen.length);
        const body = { version, open: [], claimed: [String(version).padStart(7, "0")], results: asked.map((key) => ({ idempotencyKey: key, result: { result: "refused", code: "not_connected" } })) };
        return { status: asked.length > LEDGER_RESULT_KEYS_MAX ? 400 : 200, text: async () => JSON.stringify(body) };
      },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    return { audit, seen };
  };
  const manyKeys = Array.from({ length: LEDGER_RESULT_KEYS_MAX + 8 }, (_, i) => `order-key-${String(i).padStart(10, "0")}`);

  test("F103 more keys than the server takes are asked in several reads and merged, never cut", async () => {
    const { audit, seen } = splitAudit(() => 5);
    const view = await audit.ledger(manyKeys);
    expect(seen).toHaveLength(2);
    expect(view?.results.map((row) => row.idempotencyKey).sort()).toEqual([...manyKeys].sort());
    expect(view?.version).toBe(5);
    expect(view?.claimed).toEqual(["0000005"]);
  });

  test("F110 split reads that answer different versions are asked again whole until one version answers them all", async () => {
    const { audit, seen } = splitAudit((read) => (read <= 2 ? read + 3 : 6));
    const view = await audit.ledger(manyKeys);
    expect(seen).toHaveLength(4);
    expect(view?.version).toBe(6);
    expect(view?.results).toHaveLength(manyKeys.length);
  });

  test("F110 split reads that never agree on a version give no ledger after a bounded number of rounds", async () => {
    const { audit, seen } = splitAudit((read) => read);
    expect(await audit.ledger(manyKeys)).toBeNull();
    expect(seen).toHaveLength(2 * LEDGER_PART_ATTEMPTS);
  });

  test("F113 the fake client takes any number of keys like HttpOrderAudit, and only its HTTP boundary refuses more than the server takes", async () => {
    const server = new FakeLedgerServer();
    const keys = Array.from({ length: LEDGER_RESULT_KEYS_MAX + 1 }, (_, i) => `k${i}`);
    expect(await server.ledger(keys)).not.toBeNull();
    const asked = (part: string[]) => answerLedgerHttp(server, "ledger", new URLSearchParams({ results: part.join(",") }), null);
    expect((await asked(keys)).status).toBe(400);
    expect((await asked([...keys.slice(0, LEDGER_RESULT_KEYS_MAX), keys[0]!])).status).toBe(200);
  });

  test("F113 over the HTTP boundary the fake ledger answers HttpOrderAudit as it answers a direct caller", async () => {
    const server = new FakeLedgerServer();
    const clock = new FakeClock();
    const audit = new HttpOrderAudit({
      baseUrl: "https://api.example",
      fetch: async (url, init) => {
        const parsed = new URL(url);
        const answer = await answerLedgerHttp(server, parsed.pathname.split("/").pop() as FakeHttpPath, parsed.searchParams, typeof init?.body === "string" ? JSON.parse(init.body) : null);
        return { status: answer.status, text: async () => (answer.body === undefined ? "" : JSON.stringify(answer.body)) };
      },
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const request = { order: { deviceKey: "A".repeat(43), command: PLACE, idempotencyKey: KEY, signedAtMs: 5, signature: "S".repeat(86) }, origin: "web" as const };
    expect((await audit.intent(request)).kind).toBe("recorded");
    expect((await audit.intent(request)).kind).toBe("duplicate");
    expect(await audit.result({ idempotencyKey: KEY, result: { result: "duplicate" } })).toMatchObject({ kind: "recorded" });
    expect(server.snapshot().open.map((row) => row.idempotencyKey)).toEqual([KEY]);
    server.nowMs += ORDER_WINDOW_MS + 1;
    expect(await audit.sendStarted(KEY)).toBe("closed");
    expect((await audit.ledger())?.open).toEqual([]);
    expect(await audit.sendStarted("never-recorded")).toBe("not_found");
    expect(await audit.result({ idempotencyKey: "never-recorded", result: { result: "duplicate" } })).toEqual({ kind: "gone" });
  });

  test("a malformed ledger reads as no ledger", async () => {
    const good = { version: 3, open: [], claimed: ["0000001"], results: [{ idempotencyKey: KEY, result: { result: "refused", code: "not_connected" } }] };
    expect(await http([{ status: 200, body: good }]).audit.ledger([KEY])).toEqual(good);
    expect(await http([{ status: 200, body: { ...good, claimed: [1] } }]).audit.ledger()).toBeNull();
    expect(await http([{ status: 200, body: { ...good, open: [{ idempotencyKey: KEY }] } }]).audit.ledger()).toBeNull();
    expect(await http([{ status: 200, body: { ...good, open: [{ origin: "web", idempotencyKey: KEY, command: PLACE, atMs: 5 }] } }]).audit.ledger()).toBeNull();
    expect(await http([{ status: 200, body: { ...good, open: LEDGER.open } }]).audit.ledger()).toEqual({ ...good, open: LEDGER.open });
    expect(await http([{ status: 503, body: good }]).audit.ledger()).toBeNull();
  });
});

describe("send-start marks (Q251)", () => {
  test("a mark posts only the key without a device signature and only a 204 counts as marked", async () => {
    const { audit, seen, clock } = http([{ status: 204 }]);
    expect(await audit.sendStarted(KEY)).toBe("marked");
    expect(seen[0]!.url).toBe("https://api.example/v1/orders/send-started");
    expect(seen[0]!.init?.method).toBe("POST");
    expect(seen[0]!.init?.credentials).toBe("include");
    expect(JSON.parse(String(seen[0]!.init?.body))).toEqual({ idempotencyKey: KEY });
    expect(clock.pending).toBe(0);
  });

  test("a closed or expired row, a missing row and anything else are not marked", async () => {
    expect(await http([{ status: 409, body: { code: "order_intent_closed", message: "m" } }]).audit.sendStarted(KEY)).toBe("closed");
    expect(await http([{ status: 404, body: { code: "order_intent_not_found", message: "m" } }]).audit.sendStarted(KEY)).toBe("not_found");
    expect(await http([{ status: 200, body: {} }]).audit.sendStarted(KEY)).toBe("unreachable");
    expect(await http([{ status: 409, body: { code: "result_conflict", message: "m" } }]).audit.sendStarted(KEY)).toBe("unreachable");
    expect(await http([{ status: 503 }]).audit.sendStarted(KEY)).toBe("unreachable");
  });

  test("a mark that outlives its budget is aborted and counts as not marked", async () => {
    const clock = new FakeClock();
    const audit = new HttpOrderAudit({
      baseUrl: "https://api.example",
      fetch: (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const answer = audit.sendStarted(KEY);
    clock.advance(MARK_TIMEOUT_MS - 1);
    await Promise.resolve();
    let settled = false;
    void answer.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await answer).toBe("unreachable");
  });

  test("the fake server marks once, bumps the version once and refuses closed rows like the server", async () => {
    const server = new FakeLedgerServer();
    expect(await server.sendStarted(KEY)).toBe("not_found");
    await server.intent({ order: ORDER, origin: "web" });
    expect((await server.ledger())!.open[0]!.sendStarted).toBe(false);
    expect(await server.sendStarted(KEY)).toBe("marked");
    expect(await server.sendStarted(KEY)).toBe("marked");
    const view = (await server.ledger())!;
    expect(view.version).toBe(2);
    expect(view.open[0]!.sendStarted).toBe(true);
    await server.result({ idempotencyKey: KEY, result: { result: "refused", code: "not_connected" } });
    expect(await server.sendStarted(KEY)).toBe("closed");
    server.down = true;
    expect(await server.sendStarted(KEY)).toBe("unreachable");
  });

  test("the fake server refuses a mark on an amend or cancel row older than the ledger window like the server", async () => {
    const server = new FakeLedgerServer();
    server.nowMs = 1_000;
    const cancel: OrderCommand = { type: "cancel", target: TARGET, originalOrderNo: "0000901", symbol: "005930" };
    server.open("cancel-key", cancel);
    server.nowMs = 1_000 + ORDER_WINDOW_MS;
    expect(await server.sendStarted("cancel-key")).toBe("marked");
    server.open("cancel-old", cancel);
    server.nowMs += ORDER_WINDOW_MS + 1;
    const version = server.version;
    expect(await server.sendStarted("cancel-old")).toBe("closed");
    expect(server.version).toBe(version);
  });
});

describe("a user confirmation", () => {
  const scripted = (verdicts: ResultVerdict[]) => {
    const posts: unknown[] = [];
    return {
      posts,
      audit: {
        result: async (request: unknown): Promise<ResultVerdict> => {
          posts.push(request);
          return verdicts.shift() ?? { kind: "retry" };
        },
      },
    };
  };

  test("one click is one result post (invariant b)", async () => {
    const { posts, audit } = scripted([{ kind: "recorded", result: { result: "resolved", orderNo: "0000222", by: "user" }, ledger: { version: 2, open: [], claimed: [] } }]);
    let signs = 0;
    const outcome = await confirmByUser({ audit, sign: async () => (signs++, resolution("0000222")) });
    expect(outcome.kind).toBe("recorded");
    expect(posts).toEqual([{ idempotencyKey: KEY, result: { result: "resolved", orderNo: "0000222", by: "user" }, resolution: resolution("0000222") }]);
    expect(signs).toBe(1);
  });

  test("a stale signature is signed again once on the spot, never stored", async () => {
    const { posts, audit } = scripted([{ kind: "resign", code: "stale_signature" }, { kind: "resign", code: "stale_signature" }]);
    let signs = 0;
    expect(await confirmByUser({ audit, sign: async () => resolution(undefined, ++signs) })).toEqual({ kind: "failed" });
    expect(posts).toHaveLength(2);
    expect(signs).toBe(2);
  });

  test("an unbound device key is bound once in the same place (F30)", async () => {
    const { posts, audit } = scripted([{ kind: "resign", code: "device_key_required" }, { kind: "gone" }]);
    let binds = 0;
    expect(await confirmByUser({ audit, sign: async () => resolution(), bind: async () => (binds++, true) })).toEqual({ kind: "gone" });
    expect(posts).toHaveLength(2);
    expect(binds).toBe(1);
  });

  test("a failed post or a refused signature ends the click without another post", async () => {
    const down = scripted([{ kind: "retry" }]);
    expect(await confirmByUser({ audit: down.audit, sign: async () => resolution() })).toEqual({ kind: "failed" });
    expect(down.posts).toHaveLength(1);
    const unsigned = scripted([]);
    expect(await confirmByUser({ audit: unsigned.audit, sign: async () => null })).toEqual({ kind: "failed" });
    expect(unsigned.posts).toHaveLength(0);
  });

  test("an unnumbered confirmation records the user resolution the contract already has (Q2)", () => {
    expect(userResolutionResult(resolution())).toEqual({ result: "resolved", by: "user" });
    expect(userResolutionResult(resolution("0000222"))).toEqual({ result: "resolved", orderNo: "0000222", by: "user" });
  });

  test("a confirmation that loses the race shows the result the server adopted (F71)", async () => {
    const server = new FakeLedgerServer();
    server.open(KEY, PLACE);
    await server.result({ idempotencyKey: KEY, result: { result: "resolved", orderNo: "0000222", by: "probe" } });
    const outcome = await confirmByUser({ audit: server, sign: async () => resolution() });
    expect(outcome).toEqual({ kind: "conflict", result: { result: "resolved", orderNo: "0000222", by: "probe" }, ledger: server.snapshot() });
  });
});

test("F99 장부 경계는 명령과 결과의 필드까지 확인한다", () => {
  const row = { origin: "web", idempotencyKey: "order-key-0000000001", command: PLACE, atMs: 1, sendStarted: true };
  const snapshot = (command: unknown) => ({ version: 1, open: [{ ...row, command }], claimed: [] });
  expect(isLedgerSnapshot(snapshot(PLACE))).toBe(true);
  expect(isLedgerSnapshot({ version: 1, open: [{ ...row, confirmHighValue: true }], claimed: [] })).toBe(true);
  expect(isLedgerSnapshot({ version: 1, open: [{ ...row, confirmHighValue: false }], claimed: [] })).toBe(true);
  expect(isLedgerSnapshot({ version: 1, open: [{ ...row, confirmHighValue: "yes" }], claimed: [] })).toBe(false);
  expect(isLedgerSnapshot(snapshot({ type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: "0000111" }))).toBe(true);
  expect(isLedgerSnapshot(snapshot({ type: "place" }))).toBe(false);
  expect(isLedgerSnapshot(snapshot({ ...PLACE, quantity: "3" }))).toBe(false);
  for (const result of [{ result: "accepted", orderNo: "0000222" }, { result: "duplicate" }, { result: "unknown" }, { result: "refused", code: "not_connected" }, { result: "resolved", by: "user" }, { result: "resolved", orderNo: "0000222", by: "probe" }]) expect(isAuditResult(result)).toBe(true);
  for (const result of [{ result: "accepted" }, { result: "refused" }, { result: "resolved" }, { result: "resolved", by: "someone" }, { result: "resolved", orderNo: 222, by: "user" }, { result: "later" }]) expect(isAuditResult(result)).toBe(false);
});
