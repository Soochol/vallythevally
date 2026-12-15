import { describe, expect, test, vi } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { ApiRequestError } from "../../api/http";
import { type AmendOutcome, type AmendPorts, type Exclusion, runAmendBatch, statusOfAmendBatch, unansweredIdOf } from "./amendBatch";
import type { NotedCommand } from "../../orders/order/notedCommand";

const order = (orderNo: string, price: number, openQuantity: number, side: "buy" | "sell" = "buy"): TradingOpenOrder =>
  ({ orderNo, code: "005930", name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx", credit: false });

const command = (patch: Partial<NotedCommand>): NotedCommand =>
  ({ commandId: "c", accountRef: "a", kind: "modify", code: "005930", venue: "krx", quantity: 5, price: 69_800, targetOrderNo: "1", state: "accepted", reason: null, orderNo: "9", reconciled: false, createdAt: 1, updatedAt: 1, ...patch });

const PLANNED = [order("1", 70_000, 5), order("2", 70_000, 7), order("3", 69_900, 3)];
const BATCH = { side: "buy" as const, price: 69_800, orders: PLANNED, retry: vi.fn() };

const ports = (patch: Partial<AmendPorts> = {}): AmendPorts => ({
  openOrders: async () => PLANNED,
  executions: async () => [],
  awaitsAnswer: () => false,
  claim: (planned) => ({ commandId: `cmd-${planned.orderNo}`, settle: () => {} }),
  amend: async () => command({}),
  refusal: () => null,
  settled: () => {},
  ...patch,
});

describe("runAmendBatch", () => {
  test("미체결을 한 번 새로 읽어 남은 수량으로 차례대로 보내고 사라진 주문과 방향이 다른 주문은 뺀다", async () => {
    const openOrders = vi.fn(async () => [order("1", 70_000, 2), order("3", 69_900, 3, "sell")]);
    const amend = vi.fn(async (_order: TradingOpenOrder) => command({}));
    const result = await runAmendBatch(BATCH, "005930", ports({ openOrders, amend }));
    expect(openOrders).toHaveBeenCalledTimes(1);
    expect(amend.mock.calls.map(([sent]) => [sent.orderNo, sent.openQuantity])).toEqual([["1", 2]]);
    expect(result.outcomes.map((outcome) => outcome.kind)).toEqual(["accepted", "excluded", "excluded"]);
  });

  test("답을 받지 못한 명령만 원장에 남기고 그 번호를 돌려준다", async () => {
    const settled: [string, string][] = [];
    const replies: (() => Promise<NotedCommand>)[] = [
      async () => command({}),
      async () => { throw new ApiRequestError("network", "끊김"); },
      async () => { throw new ApiRequestError("conflict", "계좌가 바뀌었습니다"); },
    ];
    const result = await runAmendBatch(BATCH, "005930", ports({
      claim: (planned) => ({ commandId: `cmd-${planned.orderNo}`, settle: (settlement) => settled.push([planned.orderNo, settlement]) }),
      amend: () => replies.shift()!(),
    }));
    expect(settled).toEqual([["1", "answered"], ["2", "unanswered"], ["3", "answered"]]);
    expect(unansweredIdOf(result)).toBe("cmd-2");
  });

  test("다른 곳에서 보내는 중인 주문은 보내지 않는다", async () => {
    const amend = vi.fn(async () => command({}));
    const result = await runAmendBatch(BATCH, "005930", ports({ claim: () => null, amend }));
    expect(amend).not.toHaveBeenCalled();
    expect(statusOfAmendBatch(BATCH, result)).toEqual({ tone: "warn", text: "3건은 이미 보내는 중이라 제외" });
  });

  test("제외한 사유를 체결, 다른 곳의 취소·정정, 이미 목표 가격으로 나눠 알린다", async () => {
    const executions = vi.fn(async () => [{ orderNo: "1", code: "005930", name: "삼성전자", side: "buy" as const, quantity: 5, price: 70_000, time: "100100", venue: "krx" as const }]);
    const result = await runAmendBatch(BATCH, "005930", ports({ openOrders: async () => [order("3", 69_800, 3)], executions }));
    expect(executions).toHaveBeenCalledTimes(1);
    expect(statusOfAmendBatch(BATCH, result).text).toBe("1건은 그사이 체결되어 제외 · 1건은 다른 곳에서 취소·정정되어 제외 · 1건은 이미 69,800 가격이라 제외");
  });

  test("체결 내역을 읽지 못하거나 일부만 체결된 주문은 체결로도 취소로도 말하지 않는다", async () => {
    const listed = async () => [order("2", 70_000, 7), order("3", 69_900, 3)];
    const partly = { orderNo: "1", code: "005930", name: "삼성전자", side: "buy" as const, quantity: 2, price: 70_000, time: "100100", venue: "krx" as const };
    for (const executions of [async () => [partly], async () => { throw new ApiRequestError("network", "끊김"); }]) {
      const result = await runAmendBatch(BATCH, "005930", ports({ openOrders: listed, executions }));
      expect(statusOfAmendBatch(BATCH, result).text).toBe("매수 2건 정정 접수 → 69,800 · 1건은 미체결 목록에 없어 제외");
    }
  });

  test("다시 보낸 명령의 원주문을 찾지 못하면 취소됐다고 말하지 않는다", async () => {
    const result = await runAmendBatch({ ...BATCH, orders: [PLANNED[0]!] }, "005930", ports({ openOrders: async () => [], awaitsAnswer: () => true, amend: async () => command({ state: "rejected", reason: "order_not_found" }) }));
    expect(statusOfAmendBatch(BATCH, result).text).toBe("1건은 앞서 보낸 정정이 반영됐을 수 있어 제외");
  });

  test("보낸 뒤 모든 주문이 미체결에 있으면 체결 내역을 읽지 않는다", async () => {
    const executions = vi.fn(async () => []);
    await runAmendBatch(BATCH, "005930", ports({ executions }));
    expect(executions).not.toHaveBeenCalled();
  });

  test("한 건의 실패와 결과 모름이 나머지를 멈추지 않고 다시 보내지 않는다", async () => {
    const replies: (() => Promise<NotedCommand>)[] = [
      async () => command({ state: "rejected", reason: "buy_over_buying_power" }),
      async () => { throw new ApiRequestError("network", "끊김"); },
      async () => command({ state: "rejected", reason: "order_not_found" }),
    ];
    const amend = vi.fn(() => replies.shift()!());
    const settled = vi.fn((_outcome: AmendOutcome, _done: number) => {});
    const result = await runAmendBatch(BATCH, "005930", ports({ amend, settled }));
    expect(amend).toHaveBeenCalledTimes(3);
    expect(result.outcomes.map((outcome) => outcome.kind)).toEqual(["failed", "unknown", "excluded"]);
    expect(settled.mock.calls.map(([, done]) => done)).toEqual([1, 2, 3]);
  });
});

test("미체결을 새로 읽지 못하면 하나도 보내지 않고 모두 실패로 돌려 다시 보낼 수 있게 한다", async () => {
  const amend = vi.fn(async () => command({}));
  const result = await runAmendBatch(BATCH, "005930", ports({ openOrders: async () => { throw new ApiRequestError("network", "끊김"); }, amend }));
  expect(amend).not.toHaveBeenCalled();
  expect(statusOfAmendBatch(BATCH, result)).toMatchObject({ tone: "error", text: "정정되지 않았습니다 · 주문은 원래 가격에 그대로 있습니다 · 미체결 목록을 불러오지 못했습니다", action: { label: "다시 보내기" } });
});

describe("statusOfAmendBatch", () => {
  const of = (...outcomes: AmendOutcome[]) => statusOfAmendBatch(BATCH, { outcomes, commands: [] });
  const accepted: AmendOutcome = { kind: "accepted", order: PLANNED[0]!, orderNo: "9" };
  const excluded: AmendOutcome = { kind: "excluded", order: PLANNED[1]!, why: "filled" satisfies Exclusion };
  const failed = (reason: string): AmendOutcome => ({ kind: "failed", order: PLANNED[2]!, reason });

  test("모두 접수·일부 제외·결과 모름을 한 줄로 합친다", () => {
    expect(of(accepted, accepted)).toEqual({ tone: "ok", text: "매수 2건 정정 접수 → 69,800" });
    expect(of(accepted, excluded)).toEqual({ tone: "warn", text: "매수 1건 정정 접수 → 69,800 · 1건은 그사이 체결되어 제외", coversFillsOf: [PLANNED[1]!.orderNo] });
    expect(of(accepted, { kind: "unknown", order: PLANNED[1]!, unansweredId: null }).text).toBe("매수 1건 정정 접수 → 69,800 · 1건은 결과를 확인하지 못해 미체결 목록을 다시 불러왔습니다");
  });

  test("일부 실패는 남은 가격과 같은 사유를 붙이고 실패한 주문만 한 번 다시 보낸다", () => {
    const retry = vi.fn();
    const status = statusOfAmendBatch({ ...BATCH, retry }, { outcomes: [accepted, failed("매수 가능 금액을 넘습니다")], commands: [] });
    expect(status.text).toBe("매수 1건 정정 접수 → 69,800 · 1건 실패(69,900에 그대로) · 매수 가능 금액을 넘습니다");
    expect(status.action?.label).toBe("1건 다시 보내기");
    status.action?.run();
    status.action?.run();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]![0]).toEqual(new Set(["3"]));
  });

  test("답을 받지 못한 주문이 있으면 다시 보내기는 그 주문과 실패한 주문을 한 번만 보낸다", () => {
    const retry = vi.fn();
    const run = vi.fn();
    const outcomes: AmendOutcome[] = [accepted, { kind: "unknown", order: PLANNED[1]!, unansweredId: "cmd-2" }, failed("매수 가능 금액을 넘습니다")];
    const status = statusOfAmendBatch({ ...BATCH, retry }, { outcomes, commands: [] }, { label: "다시 보내기 · 계좌 12", run });
    expect(status).toMatchObject({ tone: "error", action: { label: "다시 보내기 · 계좌 12" } });
    status.action?.run();
    status.action?.run();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toEqual([PLANNED[1], PLANNED[2]]);
    expect(retry).not.toHaveBeenCalled();
  });

  test("하나도 옮기지 못하면 주문이 그대로 있다고 알린다", () => {
    expect(of(failed("가"), failed("나")).text).toBe("정정되지 않았습니다 · 주문은 69,900에 그대로 있습니다");
    expect(of(failed("가")).action?.label).toBe("다시 보내기");
  });
});
