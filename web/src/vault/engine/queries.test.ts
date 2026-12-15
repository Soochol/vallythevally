import { describe, expect, test } from "vitest";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import { QueryDesk, type QueryTarget } from "./queries";
import type { EngineOrderWire } from "./types";

const TARGET = { broker: "kiwoom", brokerAccount: "5000000100" };
const OK: GatewayOutcome = { status: "ok", reply: { type: "balance", balance: { purchaseWon: 1, evaluationWon: 2, profitWon: 1 } } };
const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

class FakeTarget implements QueryTarget {
  readonly replies: { id: number; outcome: GatewayOutcome; text?: string }[] = [];
  queryResult(id: number, outcome: GatewayOutcome, text?: string): void {
    this.replies.push(text === undefined ? { id, outcome } : { id, outcome, text });
  }
}

function rig(ready = true) {
  const sent: EngineOrderWire[] = [];
  const desk = new QueryDesk<FakeTarget>({ engineReady: () => ready, send: (command) => sent.push(command) });
  return { desk, sent };
}

const requestOf = (wire: EngineOrderWire | undefined): number => (wire as Extract<EngineOrderWire, { type: "query_account" }>).request;

describe("계좌 조회 데스크(워커 안)", () => {
  test("조회는 서로 다른 요청 번호로 엔진에 보내고, 결과는 물은 포트와 id로만 돌려준다", () => {
    const r = rig();
    const a = new FakeTarget();
    const b = new FakeTarget();
    r.desk.ask(a, 11, TARGET, { type: "balance" });
    r.desk.ask(b, 12, TARGET, { type: "buying_power", symbol: "005930", price: 70_000 });
    expect(r.sent).toHaveLength(2);
    expect(r.sent[0]).toMatchObject({ type: "query_account", target: TARGET, query: { type: "balance" } });
    expect(requestOf(r.sent[0])).not.toBe(requestOf(r.sent[1]));
    expect(r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(a.replies).toEqual([]);
    expect(b.replies).toEqual([{ id: 12, outcome: OK }]);
    expect(r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(b.replies).toHaveLength(1);
  });

  test("엔진이 준비되지 않았으면 보내지 않고 not_connected로 답하며, 조회 결과가 아닌 사건은 건드리지 않는다", () => {
    const r = rig(false);
    const port = new FakeTarget();
    r.desk.ask(port, 5, TARGET, { type: "holdings" });
    expect(r.sent).toEqual([]);
    expect(port.replies).toEqual([{ id: 5, outcome: NOT_CONNECTED }]);
    expect(r.desk.onEvent({ type: "order_manual", key: "order-key-0000000001" })).toBe(false);
  });

  test("포트가 떠나면 그 포트의 대기 조회를 지우고, 잠그면 기다리던 모든 포트에 not_connected로 답한다", () => {
    const r = rig();
    const a = new FakeTarget();
    const b = new FakeTarget();
    r.desk.ask(a, 1, TARGET, { type: "open_orders" });
    r.desk.ask(b, 2, TARGET, { type: "fills" });
    r.desk.drop(a);
    r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[0]), outcome: OK });
    expect(a.replies).toEqual([]);
    r.desk.lock();
    expect(b.replies).toEqual([{ id: 2, outcome: NOT_CONNECTED }]);
    r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[1]), outcome: OK });
    expect(b.replies).toHaveLength(1);
  });

  test("조회 결과에 거절 문구가 실려 오면 포트에 함께 전달한다", () => {
    const r = rig();
    const port = new FakeTarget();
    r.desk.ask(port, 7, TARGET, { type: "credit_buying_power", symbol: "005930", price: 70_000 });
    expect(r.sent[0]).toMatchObject({ type: "query_account", target: TARGET, query: { type: "credit_buying_power", symbol: "005930", price: 70_000 } });
    const refused: GatewayOutcome = { status: "err", error: { code: "business_rejected", manualActionRequired: false } };
    r.desk.onEvent({ type: "account_query_result", request: requestOf(r.sent[0]), outcome: refused, text: "신용 약정이 등록되지 않았습니다" });
    expect(port.replies).toEqual([{ id: 7, outcome: refused, text: "신용 약정이 등록되지 않았습니다" }]);
  });
});
