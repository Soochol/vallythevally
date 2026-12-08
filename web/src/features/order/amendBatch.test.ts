import { describe, expect, test, vi } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { ApiRequestError } from "../../api/http";
import { type AmendOutcome, type AmendPorts, runAmendBatch, statusOfAmendBatch } from "./amendBatch";
import type { NotedCommand } from "./statusText";

const order = (orderNo: string, price: number, openQuantity: number, side: "buy" | "sell" = "buy"): TradingOpenOrder =>
  ({ orderNo, code: "005930", name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx" });

const command = (patch: Partial<NotedCommand>): NotedCommand =>
  ({ commandId: "c", accountRef: "a", kind: "modify", code: "005930", venue: "krx", quantity: 5, price: 69_800, targetOrderNo: "1", state: "accepted", reason: null, orderNo: "9", reconciled: false, createdAt: 1, updatedAt: 1, ...patch });

const PLANNED = [order("1", 70_000, 5), order("2", 70_000, 7), order("3", 69_900, 3)];
const BATCH = { side: "buy" as const, price: 69_800, orders: PLANNED, retry: vi.fn() };

const ports = (patch: Partial<AmendPorts> = {}): AmendPorts => ({
  openOrders: async () => PLANNED,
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
  const excluded: AmendOutcome = { kind: "excluded", order: PLANNED[1]! };
  const failed = (reason: string): AmendOutcome => ({ kind: "failed", order: PLANNED[2]!, reason });

  test("모두 접수·일부 제외·결과 모름을 한 줄로 합친다", () => {
    expect(of(accepted, accepted)).toEqual({ tone: "ok", text: "매수 2건 정정 접수 → 69,800" });
    expect(of(accepted, excluded)).toEqual({ tone: "warn", text: "매수 1건 정정 접수 → 69,800 · 1건은 그사이 체결되어 제외" });
    expect(of(accepted, { kind: "unknown", order: PLANNED[1]! }).text).toBe("매수 1건 정정 접수 → 69,800 · 1건은 결과를 확인하지 못해 미체결 목록을 다시 불러왔습니다");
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

  test("하나도 옮기지 못하면 주문이 그대로 있다고 알린다", () => {
    expect(of(failed("가"), failed("나")).text).toBe("정정되지 않았습니다 · 주문은 69,900에 그대로 있습니다");
    expect(of(failed("가")).action?.label).toBe("다시 보내기");
  });
});
