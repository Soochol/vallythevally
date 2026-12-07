import { describe, expect, test } from "vitest";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import { confirmByUser, type ResultVerdict } from "./orderAudit";
import { FakeLedgerServer } from "./orderAuditFake";
import { REPORT_RETRY_FIRST_MS, REPORT_RETRY_MAX_MS } from "./orderBudget";
import { OrderReporter, type ReportEnd } from "./orderReporter";
import { FakeClock } from "./testkit";

const ACCOUNT = "kiwoom:5000000100";
const OTHER_ACCOUNT = "kiwoom:5000000200";
const PLACE: OrderCommand = { type: "place", target: { broker: "kiwoom", brokerAccount: "5000000100" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 };
const ACCEPTED: OrderAuditResult = { result: "accepted", orderNo: "0000222" };
const NOT_SENT: OrderAuditResult = { result: "refused", code: "not_connected" };
const LEDGER = { version: 1, open: [], claimed: [] };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

class HeldAudit {
  readonly posts: OrderAuditResultRequest[] = [];
  private readonly answers: ((verdict: ResultVerdict) => void)[] = [];

  result = (request: OrderAuditResultRequest): Promise<ResultVerdict> => {
    this.posts.push(request);
    return new Promise((resolve) => this.answers.push(resolve));
  };

  answer(verdict: ResultVerdict): void {
    const next = this.answers.shift();
    if (!next) throw new Error("no post waiting");
    next(verdict);
  }
}

function reporterWith(audit: HeldAudit | FakeLedgerServer) {
  const clock = new FakeClock();
  const ends: [string, ReportEnd][] = [];
  const reporter = new OrderReporter({ audit, setTimer: clock.setTimer, clearTimer: clock.clearTimer, ended: (key, end) => ends.push([key, end]) });
  return { reporter, clock, ends };
}

describe("order reporter", () => {
  test("the same key and the same result is posted once, even from a copy of the value (F63, F77)", async () => {
    const audit = new HeldAudit();
    const { reporter, ends } = reporterWith(audit);
    reporter.report("k", ACCOUNT, ACCEPTED);
    reporter.report("k", ACCOUNT, JSON.parse(JSON.stringify(ACCEPTED)) as OrderAuditResult);
    expect(audit.posts).toHaveLength(1);
    audit.answer({ kind: "recorded", result: ACCEPTED, ledger: LEDGER });
    await flush();
    reporter.report("k", ACCOUNT, { orderNo: "0000222", result: "accepted" });
    expect(audit.posts).toHaveLength(1);
    expect(ends).toEqual([["k", { kind: "recorded", result: ACCEPTED, ledger: LEDGER }]]);
  });

  test("a different result for a key in flight follows once the first post ends", async () => {
    const audit = new HeldAudit();
    const { reporter } = reporterWith(audit);
    reporter.report("k", ACCOUNT, { result: "unknown" });
    reporter.report("k", ACCOUNT, ACCEPTED);
    expect(audit.posts).toHaveLength(1);
    audit.answer({ kind: "recorded", result: { result: "unknown" }, ledger: LEDGER });
    await flush();
    expect(audit.posts.map((post) => post.result)).toEqual([{ result: "unknown" }, ACCEPTED]);
  });

  test("failures retry from five seconds, doubling up to a minute, and reset after a success", async () => {
    const audit = new HeldAudit();
    const { reporter, clock } = reporterWith(audit);
    reporter.report("k", ACCOUNT, ACCEPTED);
    const gaps: number[] = [];
    let last = clock.nowMs;
    for (let round = 0; round < 6; round += 1) {
      audit.answer({ kind: "retry" });
      await flush();
      const before = audit.posts.length;
      while (audit.posts.length === before) clock.advance(1_000);
      gaps.push(clock.nowMs - last);
      last = clock.nowMs;
    }
    expect(gaps).toEqual([REPORT_RETRY_FIRST_MS, 10_000, 20_000, 40_000, REPORT_RETRY_MAX_MS, REPORT_RETRY_MAX_MS]);
    audit.answer({ kind: "recorded", result: ACCEPTED, ledger: LEDGER });
    await flush();
    reporter.report("j", ACCOUNT, NOT_SENT);
    audit.answer({ kind: "retry" });
    await flush();
    const before = audit.posts.length;
    clock.advance(REPORT_RETRY_FIRST_MS);
    expect(audit.posts.length).toBe(before + 1);
  });

  test("a missing intent or a conflict drops the post and hands back the server's word", async () => {
    const audit = new HeldAudit();
    const { reporter, clock, ends } = reporterWith(audit);
    reporter.report("gone", ACCOUNT, NOT_SENT);
    reporter.report("lost", ACCOUNT, { result: "resolved", by: "probe" });
    audit.answer({ kind: "gone" });
    audit.answer({ kind: "conflict", result: ACCEPTED, ledger: LEDGER });
    await flush();
    clock.advance(REPORT_RETRY_MAX_MS * 4);
    expect(audit.posts).toHaveLength(2);
    expect(reporter.pendingKeys).toEqual([]);
    expect(ends).toEqual([
      ["gone", { kind: "gone" }],
      ["lost", { kind: "conflict", result: ACCEPTED, ledger: LEDGER }],
    ]);
  });

  test("an order waits only for the report of its own account already in flight", async () => {
    const audit = new HeldAudit();
    const { reporter } = reporterWith(audit);
    expect(reporter.settling(ACCOUNT)).toBeNull();
    reporter.report("k", ACCOUNT, ACCEPTED);
    reporter.report("m", OTHER_ACCOUNT, ACCEPTED);
    let settled = false;
    void reporter.settling(ACCOUNT)!.then(() => (settled = true));
    audit.answer({ kind: "recorded", result: ACCEPTED, ledger: LEDGER });
    await flush();
    expect(settled).toBe(true);
    expect(reporter.settling(ACCOUNT)).toBeNull();
    expect(reporter.settling(OTHER_ACCOUNT)).not.toBeNull();
  });
});

describe("an order waits for reports still waiting to retry (F94)", () => {
  test("a report waiting for its retry is sent at once when an order of its account needs the ledger settled", async () => {
    const server = new FakeLedgerServer();
    server.open("k", PLACE);
    const { reporter } = reporterWith(server);
    server.down = true;
    reporter.report("k", ACCOUNT, ACCEPTED);
    await flush();
    server.down = false;
    const waiting = reporter.settling(ACCOUNT);
    expect(waiting).not.toBeNull();
    await waiting;
    expect(server.rows.get("k")?.result).toEqual(ACCEPTED);
    expect(reporter.settling(ACCOUNT)).toBeNull();
  });
});

describe("an order waits for the closing report queued behind a post in flight (F107)", () => {
  test("settling ends only after the queued report of the same key has been posted", async () => {
    const audit = new HeldAudit();
    const { reporter } = reporterWith(audit);
    reporter.report("k", ACCOUNT, { result: "unknown" });
    reporter.report("k", ACCOUNT, ACCEPTED);
    let settled = false;
    void reporter.settling(ACCOUNT)!.then(() => (settled = true));
    audit.answer({ kind: "recorded", result: { result: "unknown" }, ledger: LEDGER });
    await flush();
    expect(audit.posts.map((post) => post.result)).toEqual([{ result: "unknown" }, ACCEPTED]);
    expect(settled).toBe(false);
    audit.answer({ kind: "recorded", result: ACCEPTED, ledger: LEDGER });
    await flush();
    expect(settled).toBe(true);
  });
});

describe("a crossing between the engine and the user ends on the numbered result (invariant c)", () => {
  const userConfirm = (server: FakeLedgerServer) =>
    confirmByUser({ audit: server, sign: async () => ({ deviceKey: "D".repeat(43), idempotencyKey: "k", signedAtMs: 1, signature: "S".repeat(86) }) });

  test("the engine reports first, the user's 'not placed' loses with the numbered result", async () => {
    const server = new FakeLedgerServer();
    server.open("k", PLACE);
    const { reporter, ends } = reporterWith(server);
    reporter.report("k", ACCOUNT, { result: "resolved", orderNo: "0000222", by: "probe" });
    await flush();
    const outcome = await userConfirm(server);
    expect(outcome.kind).toBe("conflict");
    expect(server.rows.get("k")!.result).toEqual({ result: "resolved", orderNo: "0000222", by: "probe" });
    expect(ends[0]![1].kind).toBe("recorded");
  });

  test("the user confirms first, the engine's numbered result replaces it", async () => {
    const server = new FakeLedgerServer();
    server.open("k", PLACE);
    const { reporter, ends } = reporterWith(server);
    expect((await userConfirm(server)).kind).toBe("recorded");
    const closedAt = server.version;
    reporter.report("k", ACCOUNT, ACCEPTED);
    await flush();
    expect(server.rows.get("k")!.result).toEqual(ACCEPTED);
    expect(server.version).toBe(closedAt + 1);
    expect(ends).toEqual([["k", { kind: "recorded", result: ACCEPTED, ledger: server.snapshot() }]]);
  });

  test("an unnumbered engine answer cannot replace a user's confirmation", async () => {
    const server = new FakeLedgerServer();
    server.open("k", PLACE);
    const { reporter, ends } = reporterWith(server);
    await userConfirm(server);
    reporter.report("k", ACCOUNT, { result: "resolved", by: "probe" });
    await flush();
    expect(server.rows.get("k")!.result).toEqual({ result: "resolved", by: "user" });
    expect(ends[0]![1]).toEqual({ kind: "conflict", result: { result: "resolved", by: "user" }, ledger: server.snapshot() });
  });
});
