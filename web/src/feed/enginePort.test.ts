import { describe, expect, expectTypeOf, test } from "vitest";
import type { EngineKeyListing } from "../vault/protocol";
import { ENGINE_READY_WAIT_MS, EnginePort, HIDDEN_RELEASE_MS, type EnginePortDeps, type EngineState, type VaultFrame } from "./enginePort";

const ORIGIN = "https://vault.synthetic.test";
const KEY = "A".repeat(43);

class Rig {
  readonly posted: { message: Record<string, unknown>; origin: string }[] = [];
  readonly window = { postMessage: (message: unknown, origin: string) => this.posted.push({ message: message as Record<string, unknown>, origin }) };
  readonly other = {};
  handler: Parameters<EnginePortDeps["listen"]>[0] | null = null;
  frameMounted = 0;
  frameRemoved = 0;
  hidden = false;
  visibilityHandler: (() => void) | null = null;
  timers: { at: number; run: () => void; live: boolean }[] = [];
  now = 0;
  readonly port: EnginePort;
  readonly states: EngineState[] = [];

  constructor() {
    this.port = new EnginePort({
      vault: { url: `${ORIGIN}/vault.html`, origin: ORIGIN },
      mountFrame: (): VaultFrame => {
        this.frameMounted += 1;
        return { contentWindow: this.window, remove: () => (this.frameRemoved += 1) };
      },
      listen: (handler) => {
        this.handler = handler;
        return () => (this.handler = null);
      },
      setTimer: (run, ms) => {
        const timer = { at: this.now + ms, run, live: true };
        this.timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => ((handle as { live: boolean }).live = false),
      visibility: {
        hidden: () => this.hidden,
        onChange: (handler) => {
          this.visibilityHandler = handler;
          return () => (this.visibilityHandler = null);
        },
      },
    });
    this.port.subscribe({ state: (state) => this.states.push(state) });
  }

  advance(ms: number): void {
    this.now += ms;
    for (const timer of this.timers) if (timer.live && timer.at <= this.now) {
      timer.live = false;
      timer.run();
    }
  }

  fromVault(data: unknown, origin = ORIGIN, source: unknown = this.window): void {
    this.handler?.({ origin, source: source as MessageEventSource | null, data });
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.visibilityHandler?.();
  }

  types(): unknown[] {
    return this.posted.map((post) => (post.message.type === "engine_command" ? (post.message.command as { type: string }).type : post.message.type));
  }
}

const status = (brokers: string[], keys = brokers.length) => ({ keys, brokers, connected: false });

describe("앱 엔진 포트", () => {
  test("금고에 키가 없으면 인사하지 않고, 키가 생기면 게이트웨이 연결과 무관하게 claimFirst 인사를 한 번 보낸다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status([]) });
    expect(rig.posted).toEqual([]);
    expect(rig.port.state).toBe("off");
    rig.fromVault({ type: "changed", reason: "key_saved", status: status([], 1) });
    expect(rig.posted).toEqual([{ message: { type: "engine_hello", version: 1, claimFirst: true, id: 1 }, origin: ORIGIN }]);
    expect(rig.port.state).toBe("starting");
    rig.fromVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
    expect(rig.posted).toHaveLength(1);
  });

  test("금고 출처와 금고 창이 아닌 쪽의 메시지는 받지 않는다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) }, "https://evil.synthetic.test");
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) }, ORIGIN, rig.other);
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) }, ORIGIN, null);
    expect(rig.posted).toEqual([]);
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    expect(rig.posted).toHaveLength(1);
  });

  test("engine_ready면 준비, engine_unavailable이면 물러나고 같은 페이지에서 다시 시도하지 않는다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.fromVault({ type: "engine_ready", version: 1 });
    expect(rig.port.state).toBe("ready");
    const other = new Rig();
    other.port.start();
    other.fromVault({ type: "ready", status: status(["kiwoom"]) });
    other.fromVault({ type: "engine_unavailable", reason: "other_engine" });
    expect(other.port.state).toBe("unavailable");
    other.fromVault({ type: "changed", reason: "key_saved", status: status(["kiwoom"]) });
    expect(other.posted).toHaveLength(1);
    other.port.command({ type: "reconnect" });
    expect(other.posted).toHaveLength(1);
  });

  test("10초 안에 engine_ready가 없으면 물러난다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.advance(ENGINE_READY_WAIT_MS - 1);
    expect(rig.port.state).toBe("starting");
    rig.advance(1);
    expect(rig.port.state).toBe("unavailable");
    rig.fromVault({ type: "engine_ready", version: 1 });
    expect(rig.port.state).toBe("unavailable");
  });

  test("명령은 id를 1부터 늘려 보내고, 준비된 뒤 마지막 종목 목록을 다시 보낸다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.port.command({ type: "want_symbols", symbols: ["005930"] });
    expect(rig.posted).toEqual([]);
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.port.command({ type: "want_symbols", symbols: ["005930", "000660"] });
    rig.fromVault({ type: "engine_ready", version: 1 });
    expect(rig.posted.map((post) => post.message.id)).toEqual([1, 2, 3]);
    expect(rig.posted.at(-1)!.message.command).toEqual({ type: "want_symbols", symbols: ["005930", "000660"] });
  });

  test("60초 넘게 숨겨지면 빈 종목 목록을 보내고, 다시 보이면 마지막 목록을 보낸다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.fromVault({ type: "engine_ready", version: 1 });
    rig.port.command({ type: "want_symbols", symbols: ["005930"] });
    rig.posted.length = 0;
    rig.setHidden(true);
    rig.advance(HIDDEN_RELEASE_MS - 1);
    expect(rig.posted).toEqual([]);
    rig.advance(1);
    expect(rig.posted.map((post) => post.message.command)).toEqual([{ type: "want_symbols", symbols: [] }]);
    rig.port.command({ type: "want_symbols", symbols: ["005930", "000660"] });
    expect(rig.posted).toHaveLength(1);
    rig.setHidden(false);
    expect(rig.posted.at(-1)!.message.command).toEqual({ type: "want_symbols", symbols: ["005930", "000660"] });
  });

  test("60초 안에 다시 보이면 아무것도 보내지 않는다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.fromVault({ type: "engine_ready", version: 1 });
    rig.posted.length = 0;
    rig.setHidden(true);
    rig.advance(30_000);
    rig.setHidden(false);
    rig.advance(HIDDEN_RELEASE_MS);
    expect(rig.posted).toEqual([]);
  });

  test("키 목록·사건·시세를 구독자에게 나누고, 키 목록에는 id·증권사·별칭만 남긴다", () => {
    const rig = new Rig();
    const got: unknown[] = [];
    rig.port.subscribe({ keys: (keys) => got.push(["keys", keys]), event: (event) => got.push(["event", event]), market: (data) => got.push(["market", data]) });
    rig.port.start();
    rig.fromVault({ type: "engine_keys", keys: [{ id: KEY, broker: "kiwoom", alias: "주계좌", appKey: "SYNTH-APPKEY", appSecret: "SYNTH-SECRET", token: "SYNTH-TOKEN" }, { id: "short", broker: "kiwoom", alias: "x" }, { id: KEY, broker: "nobody", alias: "x" }] });
    rig.fromVault({ type: "engine_event", event: { type: "key", key: KEY, view: { type: "ready" } } });
    rig.fromVault({ type: "engine_market", data: [{ type: "program", symbol: "005930", rows: [] }] });
    rig.fromVault({ type: "engine_market", data: "oops" });
    rig.fromVault({ type: "engine_audit", id: 1, call: { kind: "unresolved" } });
    rig.fromVault({ type: "result", id: 1, status: status([]) });
    expect(got).toEqual([
      ["keys", [{ id: KEY, broker: "kiwoom", alias: "주계좌", disabled: false }]],
      ["event", { type: "key", key: KEY, view: { type: "ready" } }],
      ["market", [{ type: "program", symbol: "005930", rows: [] }]],
    ]);
    expect(rig.posted).toEqual([]);
  });

  test("앱으로 나가는 키 목록 형은 id·증권사·별칭·쓰지 않기 여부뿐이다", () => {
    expectTypeOf<keyof EngineKeyListing>().toEqualTypeOf<"id" | "broker" | "alias" | "disabled">();
  });

  test("멈추면 금고 창을 지우고 꺼짐으로 돌아간다", () => {
    const rig = new Rig();
    rig.port.start();
    rig.port.start();
    expect(rig.frameMounted).toBe(1);
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    rig.port.stop();
    expect(rig.frameRemoved).toBe(1);
    expect(rig.port.state).toBe("off");
    expect(rig.handler).toBeNull();
  });

  test("엔진이 준비되기 전에는 요청을 보내지 않고, 준비되면 번호를 붙여 보내며 답과 감사 요청을 구독자에게 나눈다", () => {
    const rig = new Rig();
    const replies: unknown[] = [];
    rig.port.subscribe({ reply: (reply) => replies.push(reply) });
    rig.port.start();
    expect(rig.port.request({ type: "engine_query" })).toBeNull();
    rig.fromVault({ type: "ready", status: status(["kiwoom"]) });
    expect(rig.port.request({ type: "engine_query" })).toBeNull();
    rig.fromVault({ type: "engine_ready", version: 1 });
    const id = rig.port.request({ type: "engine_query", query: { type: "balance" } });
    expect(id).toBe(2);
    expect(rig.posted.at(-1)).toEqual({ message: { type: "engine_query", query: { type: "balance" }, id: 2 }, origin: ORIGIN });
    rig.fromVault({ type: "engine_query_result", id: 2, outcome: { status: "ok", reply: { type: "done" } } });
    rig.fromVault({ type: "engine_audit", id: 7, call: { kind: "unresolved" } });
    rig.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: true } });
    rig.fromVault({ type: "engine_order_event", event: { type: "order_switch", enabled: true } }, "https://evil.synthetic.test");
    expect(replies.map((reply) => (reply as { type: string }).type)).toEqual(["engine_query_result", "engine_audit", "engine_order_event"]);
    rig.port.answer({ type: "engine_audit_reply", id: 7, status: 200, body: null });
    expect(rig.posted.at(-1)).toEqual({ message: { type: "engine_audit_reply", id: 7, status: 200, body: null }, origin: ORIGIN });
  });
});
