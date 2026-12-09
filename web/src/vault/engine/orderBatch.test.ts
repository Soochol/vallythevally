import { describe, expect, test } from "vitest";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import CONTRACT_ORDERS from "../../../../crates/contract/src/orders_user.rs?raw";
import BATCHABLE_FIXTURE from "../../../../crates/contract/tests/fixtures/order_batchable.json?raw";
import type { HttpAuditDeps } from "./orderAudit";
import { answerLedgerHttp, FakeLedgerServer, type FakeHttpAnswer, type FakeHttpPath } from "./orderAuditFake";
import { INTENT_GATHER_MS, isBatchableResult, ORDER_BATCH_MAX, RESULT_GATHER_MS, workerOrderAudit } from "./orderBatch";
import { INTENT_TIMEOUT_MS } from "./orderBudget";
import { FakeClock } from "./testkit";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" } as const;
const SERVER_MS = 60;
const WRITES_PER_SECOND = 10;
const WRITE_BURST = 50;
const keyOf = (index: number): string => "batch-key-" + String(index).padStart(10, "0");
const place = (quantity: number): OrderCommand => ({ type: "place", target: TARGET, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity });
const intentOf = (index: number): OrderIntentRequest => ({ origin: "web", order: { deviceKey: "D".repeat(43), command: place(index + 1), idempotencyKey: keyOf(index), signedAtMs: 1, signature: "S".repeat(86) } });
const acceptedOf = (index: number): OrderAuditResultRequest => ({ idempotencyKey: keyOf(index), result: { result: "accepted", orderNo: String(1_000 + index) } });
const indexes = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function rig(answerFor: (path: FakeHttpPath, answer: FakeHttpAnswer) => FakeHttpAnswer | "lost" = (_path, answer) => answer) {
  const clock = new FakeClock();
  const server = new FakeLedgerServer();
  const calls: { readonly path: FakeHttpPath; readonly items: number }[] = [];
  let tokens = WRITE_BURST;
  let refilledAtMs = clock.nowMs;
  let limited = 0;
  const fetch: HttpAuditDeps["fetch"] = (url, request = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname.split("/").pop() as FakeHttpPath;
    const body: unknown = request.body === undefined ? null : JSON.parse(request.body as string);
    calls.push({ path, items: Array.isArray(body) ? body.length : 1 });
    tokens = Math.min(WRITE_BURST, tokens + ((clock.nowMs - refilledAtMs) / 1_000) * WRITES_PER_SECOND);
    refilledAtMs = clock.nowMs;
    const admitted = tokens >= 1;
    if (admitted) tokens -= 1;
    else limited += 1;
    return new Promise((resolve, reject) => {
      request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      clock.setTimer(() => {
        void (admitted ? answerLedgerHttp(server, path, parsed.searchParams, body) : Promise.resolve<FakeHttpAnswer>({ status: 429 })).then((raw) => {
          const answer = answerFor(path, raw);
          if (answer === "lost") return;
          resolve(new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status }));
        });
      }, SERVER_MS);
    });
  };
  const audit = workerOrderAudit({ baseUrl: "https://audit.synthetic.test", fetch, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const run = async (ms: number): Promise<void> => {
    for (let passed = 0; passed < ms; passed += 5) {
      await flush();
      clock.advance(5);
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  return { clock, server, calls, audit, run, limited: () => limited, paths: () => calls.map((call) => call.path) };
}

describe("워커 감사 묶음", () => {
  test("묶음 상한은 contract와 같다", () => {
    expect(CONTRACT_ORDERS).toContain("pub const ORDER_BATCH_MAX: usize = " + ORDER_BATCH_MAX + ";");
  });

  test("묶음에 넣을 수 있는 결과는 Rust 계약 시험과 같은 고정값을 따른다", () => {
    const cases = JSON.parse(BATCHABLE_FIXTURE) as { name: string; batchable: boolean; request: OrderAuditResultRequest }[];
    expect(cases.some((one) => one.batchable) && cases.some((one) => !one.batchable)).toBe(true);
    expect(cases.map((one) => [one.name, isBatchableResult(one.request)])).toEqual(cases.map((one) => [one.name, one.batchable]));
  });

  test("취소 10건: 의도 호출 1번, 결과 호출 1번, 429 없음", async () => {
    const r = rig();
    const intents = indexes(10).map((index) => r.audit.intent(intentOf(index)));
    await r.run(INTENT_GATHER_MS + SERVER_MS + 10);
    expect((await Promise.all(intents)).map((verdict) => verdict.kind)).toEqual(indexes(10).map(() => "recorded"));
    const results = indexes(10).map((index) => r.audit.result(acceptedOf(index)));
    await r.run(RESULT_GATHER_MS + SERVER_MS + 10);
    expect((await Promise.all(results)).map((verdict) => verdict.kind)).toEqual(indexes(10).map(() => "recorded"));
    expect(r.calls).toEqual([{ path: "intents", items: 10 }, { path: "results", items: 10 }]);
    expect(r.limited()).toBe(0);
    expect(r.clock.pending).toBe(0);
  });

  test("한 건뿐이면 기존 경로로 보낸다", async () => {
    const r = rig();
    const intent = r.audit.intent(intentOf(0));
    await r.run(SERVER_MS + 10);
    await intent;
    const result = r.audit.result(acceptedOf(0));
    await r.run(RESULT_GATHER_MS + SERVER_MS + 10);
    await result;
    expect(r.paths()).toEqual(["intent", "result"]);
  });

  test("20건을 넘으면 나눠 보내고 남은 한 건은 기존 경로다", async () => {
    const r = rig();
    const intents = indexes(ORDER_BATCH_MAX + 1).map((index) => r.audit.intent(intentOf(index)));
    await r.run(SERVER_MS + 20);
    await Promise.all(intents);
    expect(r.calls).toEqual([{ path: "intents", items: ORDER_BATCH_MAX }, { path: "intent", items: 1 }]);
  });

  test("25ms 안에 모인 결과는 한 번에 가고 그 뒤 것은 다음 호출이다", async () => {
    const r = rig();
    for (const index of indexes(4)) r.server.open(keyOf(index), place(index + 1));
    const early = [r.audit.result(acceptedOf(0))];
    await r.run(RESULT_GATHER_MS - 5);
    early.push(r.audit.result(acceptedOf(1)));
    await r.run(10);
    const late = [r.audit.result(acceptedOf(2)), r.audit.result(acceptedOf(3))];
    await r.run(RESULT_GATHER_MS + SERVER_MS + 20);
    await Promise.all([...early, ...late]);
    expect(r.calls).toEqual([{ path: "results", items: 2 }, { path: "results", items: 2 }]);
  });

  test("의도를 보낼 때 모으고 있던 결과를 먼저 보낸다", async () => {
    const r = rig();
    r.server.open(keyOf(0), place(1));
    const result = r.audit.result(acceptedOf(0));
    const intent = r.audit.intent(intentOf(1));
    await r.run(SERVER_MS + 20);
    await Promise.all([result, intent]);
    expect(r.paths()).toEqual(["result", "intent"]);
  });

  test("사용자 확정 결과는 묶지 않고 바로 기존 경로로 보낸다", async () => {
    const r = rig();
    for (const index of indexes(2)) r.server.open(keyOf(index), place(index + 1));
    const confirmed = r.audit.result({ idempotencyKey: keyOf(0), result: { result: "resolved", by: "user" } });
    await flush();
    expect(r.paths()).toEqual(["result"]);
    await r.run(SERVER_MS + 10);
    await confirmed;
  });

  test("항목마다 따로 판정한다: 거절·중복·충돌·없음", async () => {
    const r = rig();
    r.server.open(keyOf(0), place(1));
    r.server.open(keyOf(1), place(99));
    const intents = [r.audit.intent(intentOf(0)), r.audit.intent(intentOf(1)), r.audit.intent(intentOf(2))];
    await r.run(SERVER_MS + 10);
    expect((await Promise.all(intents)).map((verdict) => (verdict.kind === "refused" ? verdict.code : verdict.kind))).toEqual(["duplicate", "idempotency_conflict", "recorded"]);
    r.server.rows.get(keyOf(0))!.result = { result: "refused", code: "not_connected" };
    const results = [r.audit.result(acceptedOf(2)), r.audit.result({ idempotencyKey: keyOf(0), result: { result: "refused", code: "broker_unavailable" } }), r.audit.result(acceptedOf(7))];
    await r.run(RESULT_GATHER_MS + SERVER_MS + 10);
    const verdicts = await Promise.all(results);
    expect(verdicts.map((verdict) => verdict.kind)).toEqual(["recorded", "conflict", "gone"]);
    expect(verdicts[1]).toMatchObject({ result: { result: "refused", code: "not_connected" } });
  });

  test("묶음이 닿지 않으면 그 의도는 모두 못 닿음이고 결과는 모두 다시 보낸다", async () => {
    const r = rig(() => "lost");
    const intents = indexes(3).map((index) => r.audit.intent(intentOf(index)));
    await r.run(INTENT_TIMEOUT_MS + 20);
    expect((await Promise.all(intents)).map((verdict) => verdict.kind)).toEqual(["unreachable", "unreachable", "unreachable"]);
    const refused = rig((_path, answer) => ({ status: 503, body: answer.body }));
    const results = indexes(3).map((index) => refused.audit.result(acceptedOf(index)));
    await refused.run(RESULT_GATHER_MS + SERVER_MS + 10);
    expect((await Promise.all(results)).map((verdict) => verdict.kind)).toEqual(["retry", "retry", "retry"]);
  });

  test("답의 항목 수가 보낸 수와 다르면 묶음 전체를 못 닿음으로 보고 의도는 보내지 않고 결과는 다시 보낸다", async () => {
    const shortOf = (answer: FakeHttpAnswer): FakeHttpAnswer => {
      const body = answer.body as { items: unknown[]; ledger: unknown };
      return { status: 200, body: { ...body, items: body.items.slice(1) } };
    };
    const intending = rig((_path, answer) => shortOf(answer));
    const intents = indexes(3).map((index) => intending.audit.intent(intentOf(index)));
    await intending.run(SERVER_MS + 10);
    expect((await Promise.all(intents)).map((verdict) => verdict.kind)).toEqual(["unreachable", "unreachable", "unreachable"]);
    expect(intending.calls).toEqual([{ path: "intents", items: 3 }]);
    const reporting = rig((_path, answer) => shortOf(answer));
    for (const index of indexes(3)) reporting.server.open(keyOf(index), place(index + 1));
    const results = indexes(3).map((index) => reporting.audit.result(acceptedOf(index)));
    await reporting.run(RESULT_GATHER_MS + SERVER_MS + 10);
    expect((await Promise.all(results)).map((verdict) => verdict.kind)).toEqual(["retry", "retry", "retry"]);
  });

  test("답에 빠지거나 순서가 어긋난 항목은 받은 것으로 치지 않는다", async () => {
    const r = rig((_path, answer) => {
      const body = answer.body as { items: unknown[]; ledger: unknown };
      return { status: 200, body: { ...body, items: [body.items[1], body.items[0]] } };
    });
    const intents = indexes(3).map((index) => r.audit.intent(intentOf(index)));
    await r.run(SERVER_MS + 10);
    expect((await Promise.all(intents)).map((verdict) => verdict.kind)).toEqual(["unreachable", "unreachable", "unreachable"]);
  });
});
