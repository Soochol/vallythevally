import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import { STAGE_SHOW_AFTER_MS } from "../features/order/orderStage";
import { linesOf, RECHECK_MS, settledKey, useUnresolvedStore } from "../features/order/unresolved";
import { answerLedgerHttp, FakeLedgerServer } from "../vault/engine/orderAuditFake";
import { LEDGER_POLL_MS } from "../vault/engine/orderBudget";
import { FakeClock } from "../vault/engine/testkit";
import type { DeskEvent } from "../vault/engine/types";
import { closedResultOf } from "../features/order/unresolved";
import { HttpOrderAudit } from "../vault/engine/orderAudit";
import { watchLedger } from "./unresolvedWatch";

const ACCOUNT = "kiwoom:5000000100";
const PLACE: OrderCommand = { type: "place", target: { broker: "kiwoom", brokerAccount: "5000000100" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

function rig() {
  const clock = new FakeClock();
  const server = new FakeLedgerServer();
  const heard: number[] = [];
  let emit: (event: DeskEvent) => void = () => undefined;
  const watch = watchLedger({
    events: (handler) => {
      emit = handler;
      return () => {
        emit = () => undefined;
      };
    },
    audit: server,
    heard: (version) => heard.push(version),
    now: () => clock.nowMs,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const lines = () => linesOf(useUnresolvedStore.getState(), ACCOUNT);
  return { clock, server, heard, watch, emit: (event: DeskEvent) => emit(event), lines };
}

function httpRig(beforeAnswer: (asked: readonly string[], server: FakeLedgerServer) => void) {
  const clock = new FakeClock();
  const server = new FakeLedgerServer();
  let emit: (event: DeskEvent) => void = () => undefined;
  const audit = new HttpOrderAudit({
    baseUrl: "https://api.example",
    fetch: async (url) => {
      const query = new URL(url).searchParams;
      beforeAnswer(query.get("results")?.split(",").filter((key) => key !== "") ?? [], server);
      const answer = await answerLedgerHttp(server, "ledger", query, null);
      return { status: answer.status, text: async () => JSON.stringify(answer.body ?? {}) };
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const watch = watchLedger({
    events: (handler) => {
      emit = handler;
      return () => {
        emit = () => undefined;
      };
    },
    audit,
    heard: () => undefined,
    now: () => clock.nowMs,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, server, watch, emit: (event: DeskEvent) => emit(event) };
}

const MANY = ["a", ...Array.from({ length: 39 }, (_, i) => "k" + String(i).padStart(2, "0"))];

beforeEach(() => useUnresolvedStore.getState().reset());
afterEach(() => useUnresolvedStore.getState().reset());

describe("F110 32키를 넘겨 나눠 읽은 장부의 버전 일치", () => {
  test("나눠 읽는 사이 앞 조각의 열린 키가 접수로 닫혀도 없는 키로 지우지 않고 주문번호를 받는다", async () => {
    let armed = false;
    const r = httpRig((asked, server) => {
      if (!armed || asked.includes("a")) return;
      armed = false;
      void server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000777" } });
    });
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    armed = true;
    await r.watch.refresh(MANY);
    await flush();
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000777" });
    r.watch.stop();
  });

  test("나눠 읽는 사이 번호 없이 닫힌 키가 늦은 주문번호를 얻어도 옛 조각의 결과에 새 버전을 찍지 않는다", async () => {
    let armed = false;
    const r = httpRig((asked, server) => {
      if (!armed || asked.includes("a")) return;
      armed = false;
      void server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000888" } });
    });
    await flush();
    r.server.open("a", PLACE);
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    await r.watch.refresh(["a"]);
    await flush();
    expect(closedResultOf("a")?.kind).not.toBe("placed");
    armed = true;
    await r.watch.refresh(MANY);
    await flush();
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000888" });
    r.watch.stop();
  });

  test("버전이 끝내 맞지 않아 이번 판을 건너뛰면 열린 줄이 없어도 조회 주기 뒤 다시 묻는다", async () => {
    let churn = false;
    let serial = 0;
    const r = httpRig((asked, server) => {
      if (!churn || asked.includes("a") || asked.length === 0) return;
      serial += 1;
      server.open("churn-" + serial, PLACE, "app");
      void server.result({ idempotencyKey: "churn-" + serial, result: { result: "refused", code: "not_connected" } });
    });
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    churn = true;
    await r.watch.refresh(MANY.slice(1));
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000999" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    await flush();
    expect(closedResultOf("a")).toBeUndefined();
    churn = false;
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    await flush();
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000999" });
    r.watch.stop();
  });
});

describe("장부 감시", () => {
  test("처음 한 번 장부를 읽고, 열린 줄이 없으면 주기 읽기를 하지 않는다 (§6.2)", async () => {
    const r = rig();
    await flush();
    expect(r.server.count("ledger")).toBe(1);
    r.clock.advance(LEDGER_POLL_MS * 10);
    await flush();
    expect(r.server.count("ledger")).toBe(1);
    r.watch.stop();
  });

  test("워커가 넘긴 스냅샷과 엔진 보기를 그대로 쓰고, 1.5초 뒤에야 줄을 그린다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.emit({ type: "order_view", key: "a", view: "manual" });
    expect(r.lines()).toEqual([]);
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines().map((line) => [line.key, line.stage])).toEqual([["a", "manual"]]);
    r.watch.stop();
  });

  test("그려진 줄이 있는 동안만 5초마다 읽고, 서버에서 닫히면 결과를 물어 확정 줄로 바꾼다 (F50·F62)", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    const reads = r.server.count("ledger");
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", orderNo: "0000555", by: "probe" } });
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(r.server.count("ledger")).toBeGreaterThan(reads);
    await flush();
    expect(r.lines().map((line) => [line.key, line.stage, line.closed])).toEqual([["a", "resolved", { kind: "placed", orderNo: "0000555" }]]);
    expect(r.heard.at(-1)).toBe(r.server.version);
    const settled = r.server.count("ledger");
    r.clock.advance(LEDGER_POLL_MS * 4);
    await flush();
    expect(r.server.count("ledger")).toBe(settled);
    r.watch.stop();
  });

  test("다른 기기 변화는 박동 버전이 캐시보다 높을 때만 읽는다 (Q5)", async () => {
    const r = rig();
    await flush();
    const reads = r.server.count("ledger");
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.server.open("other", PLACE, "app");
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(r.server.count("ledger")).toBe(reads + 1);
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines().map((line) => [line.key, line.stage])).toEqual([["other", "outside"]]);
    r.watch.stop();
  });

  test("읽기 중 새 주문의 더 높은 스냅샷이 오면 늦게 온 옛 읽기 답은 버려진다 (F74, 불변식 f)", async () => {
    const r = rig();
    await flush();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = r.server.ledger.bind(r.server);
    const stale = await read([]);
    r.server.ledger = async () => {
      await gate;
      return stale;
    };
    const reading = r.watch.refresh();
    r.server.open("fresh", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    release();
    await reading;
    expect(useUnresolvedStore.getState().ledger?.open.map((row) => row.idempotencyKey)).toEqual(["fresh"]);
    r.watch.stop();
  });

  test("엔진이 내려가면 보기를 지워 웹 주문 줄은 수동 확정으로 보이고, 다시 뜨면 한 번 읽는다", async () => {
    const r = rig();
    r.watch.engineUp(true);
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.emit({ type: "order_view", key: "a", view: "probing" });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    expect(r.lines()[0]?.stage).toBe("checking");
    r.watch.engineUp(false);
    expect(r.lines()[0]?.stage).toBe("manual");
    const reads = r.server.count("ledger");
    r.watch.engineUp(true);
    await flush();
    expect(r.server.count("ledger")).toBe(reads + 1);
    r.watch.stop();
  });
});

describe("교차 실행에서 찾은 감시 결함", () => {
  test("F88 워커가 알린 결과는 확정 줄이 된다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    r.emit({ type: "order_closed", key: "a", result: { result: "accepted", orderNo: "0000555" } });
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000555" });
    r.watch.stop();
  });

  test("F89 물은 키가 아직 열려 있으면 닫힐 때까지 다음 읽기에서 다시 묻는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.watch.refresh(["a"]);
    await flush();
    expect(settledKey(useUnresolvedStore.getState(), "a")).toBe(false);
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000556" } });
    await r.watch.refresh();
    await flush();
    expect(settledKey(useUnresolvedStore.getState(), "a")).toBe(true);
    r.watch.stop();
  });

  test("F88 번호 없이 닫힌 줄은 다음 읽기에서 다시 물어 서버가 번호로 바꾼 결과를 받는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.watch.refresh();
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    useUnresolvedStore.getState().close("a", { result: "resolved", by: "user" });
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", orderNo: "0000557", by: "probe" } });
    await r.watch.refresh();
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000557" });
    r.watch.stop();
  });

  test("F101 열린 줄이 없는 장부의 버전이 오르면 번호 없이 닫힌 줄의 결과를 다시 물어, 늦게 기록된 주문번호를 받는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view.kind).not.toBe("placed");
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000559" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    r.watch.versionHeard(r.server.version);
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000559" });
    r.watch.stop();
  });

  test("F101 번호 없이 닫힌 줄을 다시 묻는 읽기가 실패하면 열린 줄이 없어도 잠시 뒤 다시 묻는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000560" } });
    r.server.down = true;
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view.kind).not.toBe("placed");
    r.server.down = false;
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(useUnresolvedStore.getState().closed["a"]?.view).toEqual({ kind: "placed", orderNo: "0000560" });
    r.watch.stop();
  });

  test("F101 같은 버전이 다시 와도 읽지 않는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    const reads = r.server.count("ledger");
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.watch.stop();
  });

  test("F96 확정 응답의 스냅샷도 감시를 거쳐 빠진 줄의 결과를 묻고 워커에 버전을 알린다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.server.open("b", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "b", result: { result: "accepted", orderNo: "0000558" } });
    const end = await r.server.result({ idempotencyKey: "a", result: { result: "resolved", by: "user" } });
    if (end.kind !== "recorded") throw new Error("not recorded");
    r.watch.apply(end.ledger);
    await flush();
    expect(useUnresolvedStore.getState().closed["b"]?.view).toEqual({ kind: "placed", orderNo: "0000558" });
    expect(r.heard).toContain(end.ledger.version);
    r.watch.stop();
  });
});

describe("F112·F119 읽기 재시도와 다시 묻기", () => {
  const closedByUser = async (r: ReturnType<typeof rig>, key: string) => {
    r.server.open(key, PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: key, result: { result: "resolved", by: "user" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
  };

  const failedAsk = async (r: ReturnType<typeof rig>, key: string) => {
    r.server.down = true;
    await r.watch.refresh([key]);
    await flush();
    r.server.down = false;
  };

  test("F119 열린 줄이 없어도 키 하나를 묻는 읽기가 실패하면 조회 주기 뒤 다시 묻는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000601" } });
    await failedAsk(r, "a");
    expect(closedResultOf("a")).toBeUndefined();
    r.clock.advance(LEDGER_POLL_MS);
    await flush();
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000601" });
    r.watch.stop();
  });

  test("F119 조회 주기보다 잦은 무관한 장부 알림이 와도 실패한 키의 재시도는 밀리지 않는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000602" } });
    await failedAsk(r, "a");
    for (let beat = 0; beat < 3; beat += 1) {
      r.clock.advance(LEDGER_POLL_MS - 1_000);
      r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
      await flush();
    }
    expect(closedResultOf("a")).toEqual({ kind: "placed", orderNo: "0000602" });
    r.watch.stop();
  });

  test("F112 실패 뒤 다른 읽기가 성공하면 남은 재시도는 하지 않는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    await r.server.result({ idempotencyKey: "a", result: { result: "accepted", orderNo: "0000603" } });
    await failedAsk(r, "a");
    await r.watch.refresh();
    await flush();
    const reads = r.server.count("ledger");
    r.clock.advance(LEDGER_POLL_MS * 3);
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.watch.stop();
  });

  test("F112 다시 묻기 창은 감시의 시계로 재서, 창이 지나면 번호 없는 확정을 묻지 않는다", async () => {
    const r = rig();
    await flush();
    await closedByUser(r, "a");
    r.clock.advance(RECHECK_MS + 1);
    await flush();
    r.server.open("other", PLACE, "app");
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    const reads = r.server.count("ledger");
    await r.watch.refresh();
    expect(r.server.calls.filter((call) => call.path === "ledger").slice(reads).flatMap((call) => call.body)).not.toContain("a");
    r.watch.stop();
  });

  test("F112 서버가 바꿀 수 없는 거절 결과는 다시 묻지 않는다", async () => {
    const r = rig();
    await flush();
    r.server.open("a", PLACE);
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    r.clock.advance(STAGE_SHOW_AFTER_MS);
    await flush();
    await r.server.result({ idempotencyKey: "a", result: { result: "refused", code: "not_connected" } });
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    const reads = r.server.count("ledger");
    r.server.open("other", PLACE, "app");
    r.emit({ type: "order_ledger", ledger: r.server.snapshot() });
    await flush();
    expect(r.server.count("ledger")).toBe(reads);
    r.watch.stop();
  });
});
