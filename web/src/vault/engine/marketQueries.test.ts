import { describe, expect, test } from "vitest";
import { MarketQueryDesk, type MarketQueryTarget } from "./marketQueries";
import type { EngineMarketQuery, EngineMarketQueryOutcome, EngineMarketWire } from "./types";

const OK: EngineMarketQueryOutcome = { status: "ok", json: '{"symbol":"005930"}' };
const NOT_CONNECTED: EngineMarketQueryOutcome = { status: "err", reason: "not_connected" };
const CANCELLED: EngineMarketQueryOutcome = { status: "err", reason: "cancelled" };
const BOOK_QUERY: EngineMarketQuery = { type: "order_book", symbol: "005930", venue: "combined" };
const FUND_QUERY: EngineMarketQuery = { type: "fundamentals", symbol: "005930" };

class FakeTarget implements MarketQueryTarget {
  readonly replies: { readonly id: number; readonly outcome: EngineMarketQueryOutcome }[] = [];
  marketQueryResult(id: number, outcome: EngineMarketQueryOutcome): void {
    this.replies.push({ id, outcome });
  }
}

function rig(ready = true) {
  const sent: EngineMarketWire[] = [];
  let isReady = ready;
  const desk = new MarketQueryDesk<FakeTarget>({ engineReady: () => isReady, send: (command) => sent.push(command) });
  return { desk, sent, setReady: (next: boolean) => (isReady = next) };
}

const requestOf = (wire: EngineMarketWire | undefined): number => (wire as Extract<EngineMarketWire, { type: "query_market" }>).request;

describe("MarketQueryDesk", () => {
  test("assigns distinct engine request ids and routes outcomes only to the asking port and id", () => {
    const r = rig();
    const a = new FakeTarget();
    const b = new FakeTarget();
    r.desk.ask(a, 11, BOOK_QUERY);
    r.desk.ask(b, 12, FUND_QUERY);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[0]).toMatchObject({ type: "query_market", query: BOOK_QUERY });
    expect(requestOf(r.sent[0])).not.toBe(requestOf(r.sent[1]));
    expect(r.desk.onEvent({ type: "market_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(a.replies).toEqual([]);
    expect(b.replies).toEqual([{ id: 12, outcome: OK }]);
    expect(r.desk.onEvent({ type: "market_query_result", request: requestOf(r.sent[1]), outcome: OK })).toBe(true);
    expect(b.replies).toHaveLength(1);
  });

  test("returns not_connected immediately when engine is not ready", () => {
    const r = rig(false);
    const port = new FakeTarget();
    r.desk.ask(port, 5, BOOK_QUERY);
    expect(r.sent).toEqual([]);
    expect(port.replies).toEqual([{ id: 5, outcome: NOT_CONNECTED }]);
  });

  test("cancel forwards cancel_market_query to engine and replies cancelled once", () => {
    const r = rig();
    const port = new FakeTarget();
    r.desk.ask(port, 7, BOOK_QUERY);
    const req = requestOf(r.sent[0]);
    r.desk.cancel(port, 7);
    expect(r.sent[1]).toEqual({ type: "cancel_market_query", request: req });
    expect(port.replies).toEqual([{ id: 7, outcome: CANCELLED }]);
    r.desk.onEvent({ type: "market_query_result", request: req, outcome: OK });
    expect(port.replies).toHaveLength(1);
  });

  test("drop cancels in-flight engine requests for the departing port and lock resolves remaining waiters with not_connected", () => {
    const r = rig();
    const a = new FakeTarget();
    const b = new FakeTarget();
    r.desk.ask(a, 1, BOOK_QUERY);
    r.desk.ask(b, 2, FUND_QUERY);
    const reqA = requestOf(r.sent[0]);
    const reqB = requestOf(r.sent[1]);
    r.desk.drop(a);
    expect(r.sent[2]).toEqual({ type: "cancel_market_query", request: reqA });
    r.desk.onEvent({ type: "market_query_result", request: reqA, outcome: OK });
    expect(a.replies).toEqual([]);
    r.desk.lock();
    expect(b.replies).toEqual([{ id: 2, outcome: NOT_CONNECTED }]);
    r.desk.onEvent({ type: "market_query_result", request: reqB, outcome: OK });
    expect(b.replies).toHaveLength(1);
  });
});
