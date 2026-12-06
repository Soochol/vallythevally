import { describe, expect, test } from "vitest";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { VaultReply } from "../protocol";
import { QueryDesk } from "./queries";
import type { EngineOrderWire } from "./types";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" };
const OK: GatewayOutcome = { status: "ok", reply: { type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } } };

function rig(ready = true, salt = 0.5) {
  const sent: EngineOrderWire[] = [];
  const replies: VaultReply[] = [];
  const desk = new QueryDesk({ engineReady: () => ready, send: (command) => sent.push(command), reply: (message) => replies.push(message), salt: () => salt });
  return { desk, sent, replies };
}

const requestOf = (wire: EngineOrderWire | undefined): number => (wire as Extract<EngineOrderWire, { type: "query_account" }>).request;

describe("계좌 조회 데스크", () => {
  test("조회는 페이지마다 다른 요청 번호로 엔진에 보내고, 결과는 물은 id로 돌려준다", () => {
    const r = rig();
    r.desk.ask(11, TARGET, { type: "balance" });
    r.desk.ask(12, TARGET, { type: "buying_power", symbol: "005930", price: 70_000 });
    expect(r.sent).toHaveLength(2);
    expect(r.sent[0]).toMatchObject({ type: "query_account", target: TARGET, query: { type: "balance" } });
    expect(requestOf(r.sent[0])).not.toBe(requestOf(r.sent[1]));
    expect(Number.isSafeInteger(requestOf(r.sent[0]))).toBe(true);
    expect(r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(r.replies).toEqual([{ type: "engine_query_result", id: 12, outcome: OK }]);
    expect(r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(r.replies).toHaveLength(1);
  });

  test("다른 페이지의 요청 번호와 겹치지 않는다", () => {
    const a = rig(true, 0.1);
    const b = rig(true, 0.9);
    a.desk.ask(1, TARGET, { type: "fills" });
    b.desk.ask(1, TARGET, { type: "fills" });
    expect(requestOf(a.sent[0])).not.toBe(requestOf(b.sent[0]));
    expect(a.desk.onEvent({ type: "account_query_result", request: requestOf(b.sent[0]), outcome: OK })).toBe(true);
    expect(a.replies).toEqual([]);
  });

  test("엔진이 준비되지 않았으면 보내지 않고 not_connected로 답하며, 조회 결과가 아닌 사건은 건드리지 않는다", () => {
    const r = rig(false);
    r.desk.ask(5, TARGET, { type: "holdings" });
    expect(r.sent).toEqual([]);
    expect(r.replies).toEqual([{ type: "engine_query_result", id: 5, outcome: { status: "err", error: { code: "not_connected", manualActionRequired: false } } }]);
    expect(r.desk.onEvent({ type: "order_switch", enabled: true })).toBe(false);
  });

  test("잠그면 기다리던 조회를 버린다", () => {
    const r = rig();
    r.desk.ask(1, TARGET, { type: "open_orders" });
    r.desk.lock();
    r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[0]), outcome: OK });
    expect(r.replies).toEqual([]);
  });
});
