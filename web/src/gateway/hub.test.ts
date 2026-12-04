import { describe, expect, test } from "vitest";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { GatewayRequest } from "../api/generated/contract/GatewayRequest";
import type { GatewayServerMessage } from "../api/generated/contract/GatewayServerMessage";
import { GatewayHub, type GatewaySocketEvents, type GatewayTabPort } from "./hub";
import { type GatewayWorkerMessage, NO_KEYS_RETRY_MS, NOT_CONNECTED_CLOSE, RECONNECT_DELAYS_MS, TAB_SILENCE_MS, UNSENT_CALL_WAIT_MS } from "./protocol";

const URL_BASE = "ws://127.0.0.1:9/v1/gateway";
const KIWOOM: BrokerAccountRef = { broker: "kiwoom", brokerAccount: "1234567890" };
const KIS: BrokerAccountRef = { broker: "kis", brokerAccount: "12345678-01" };
const SESSION = { brokers: ["kiwoom"], orderSwitch: false, lease: "grace_period" };

class FakeSocket {
  readonly sent: GatewayRequest[] = [];
  closed = false;
  constructor(
    readonly url: string,
    readonly on: GatewaySocketEvents,
  ) {}
  send(text: string) {
    this.sent.push(JSON.parse(text) as GatewayRequest);
  }
  close() {
    this.closed = true;
  }
  greet() {
    this.on.text(JSON.stringify(SESSION));
  }
  server(message: GatewayServerMessage) {
    this.on.text(JSON.stringify(message));
  }
  answer(index: number) {
    const request = this.sent[index]!;
    this.server({ kind: "response", id: request.id, outcome: { status: "ok", reply: { type: "done" } } });
  }
}

class Tab implements GatewayTabPort {
  readonly got: GatewayWorkerMessage[] = [];
  post(message: GatewayWorkerMessage) {
    this.got.push(message);
  }
  ticketAsks() {
    return this.got.filter((m) => m.type === "need_ticket").length;
  }
  replies() {
    return this.got.flatMap((m) => (m.type === "reply" ? [m] : []));
  }
  events() {
    return this.got.flatMap((m) => (m.type === "event" ? [m.event] : []));
  }
  lastLink() {
    return this.got.flatMap((m) => (m.type === "link" ? [m.link] : [])).at(-1);
  }
}

function harness() {
  const clock = { now: 0 };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const sockets: FakeSocket[] = [];
  const hub = new GatewayHub({
    connect: (url, on) => {
      const socket = new FakeSocket(url, on);
      sockets.push(socket);
      return socket;
    },
    now: () => clock.now,
    later: (run, ms) => {
      const timer = { at: clock.now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const advance = (ms: number) => {
    const until = clock.now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= until).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      clock.now = due.at;
      due.live = false;
      due.run();
    }
    clock.now = until;
  };
  const ticket = (tab: Tab) => hub.receive(tab, { type: "ticket", grant: { url: URL_BASE, ticket: `t${sockets.length}` } });
  const open = (tab: Tab) => {
    ticket(tab);
    sockets.at(-1)!.greet();
    return sockets.at(-1)!;
  };
  return { hub, sockets, advance, ticket, open };
}

describe("게이트웨이 연결 워커", () => {
  test("탭이 둘이어도 입장권은 한 번, 계좌 WSS는 하나다", () => {
    const { hub, sockets, open } = harness();
    const a = new Tab();
    const b = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(b, { type: "state", visible: true, watches: [] });
    expect(a.ticketAsks() + b.ticketAsks()).toBe(1);
    open(a);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe(`${URL_BASE}?ticket=t0`);
    expect(hub.linkState()).toBe("open");
    expect(b.lastLink()).toBe("open");
  });

  test("세션 답 전에 온 요청은 기다렸다 보내고, 답은 보낸 탭에만 간다", () => {
    const { hub, sockets, ticket } = harness();
    const a = new Tab();
    const b = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(b, { type: "state", visible: true, watches: [] });
    hub.receive(a, { type: "call", callId: 7, call: { type: "accounts" } });
    hub.receive(b, { type: "call", callId: 7, call: { type: "balance", target: KIWOOM } });
    ticket(a);
    expect(sockets[0]!.sent).toHaveLength(0);
    sockets[0]!.greet();
    expect(sockets[0]!.sent.map((r) => r.call.type)).toEqual(["accounts", "balance"]);
    expect(new Set(sockets[0]!.sent.map((r) => r.id)).size).toBe(2);
    sockets[0]!.answer(1);
    expect(a.replies()).toHaveLength(0);
    expect(b.replies()).toEqual([{ type: "reply", callId: 7, outcome: { status: "ok", reply: { type: "done" } }, sent: true }]);
  });

  test("Actor가 없으면(4404) 요청을 not_connected로 답하고, 금고 연결 알림이나 30초 뒤에만 다시 붙는다", () => {
    const { hub, sockets, advance, ticket } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(a, { type: "call", callId: 1, call: { type: "accounts" } });
    ticket(a);
    sockets[0]!.on.text(JSON.stringify({ code: "not_connected" }));
    sockets[0]!.on.close(NOT_CONNECTED_CLOSE);
    expect(hub.linkState()).toBe("no_keys");
    expect(a.replies()[0]!.outcome).toEqual({ status: "err", error: { code: "not_connected", manualActionRequired: false } });
    hub.receive(a, { type: "call", callId: 2, call: { type: "accounts" } });
    expect(a.replies()[1]!.outcome?.status).toBe("err");
    advance(RECONNECT_DELAYS_MS[3]);
    expect(a.ticketAsks()).toBe(1);
    hub.receive(a, { type: "retry" });
    expect(a.ticketAsks()).toBe(2);
    ticket(a);
    sockets[1]!.on.close(NOT_CONNECTED_CLOSE);
    advance(NO_KEYS_RETRY_MS);
    expect(a.ticketAsks()).toBe(3);
  });

  test("Actor가 없다는 답 뒤에도 키 삭제의 detach는 다시 붙어 게이트웨이에 보낸다", () => {
    const { hub, sockets, ticket } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(a, { type: "call", callId: 1, call: { type: "accounts" } });
    ticket(a);
    sockets[0]!.on.close(NOT_CONNECTED_CLOSE);
    expect(hub.linkState()).toBe("no_keys");
    hub.receive(a, { type: "call", callId: 2, call: { type: "detach" } });
    expect(a.ticketAsks()).toBe(2);
    ticket(a);
    sockets[1]!.greet();
    expect(sockets[1]!.sent.map((r) => r.call.type)).toEqual(["detach"]);
  });

  test("보낸 뒤 끊긴 요청은 답 없음으로 돌려주고, 다시 붙으면 구독을 다시 보낸다", () => {
    const { hub, advance, open } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [KIWOOM] });
    const first = open(a);
    expect(first.sent.map((r) => r.call)).toEqual([{ type: "watch_account", target: KIWOOM }]);
    hub.receive(a, { type: "call", callId: 3, call: { type: "open_orders", target: KIWOOM } });
    first.on.close(1006);
    expect(a.replies()).toEqual([{ type: "reply", callId: 3, outcome: null, sent: true }]);
    expect(hub.linkState()).toBe("backoff");
    advance(RECONNECT_DELAYS_MS[0]);
    expect(a.ticketAsks()).toBe(2);
    const second = open(a);
    expect(second.sent.map((r) => r.call)).toEqual([{ type: "watch_account", target: KIWOOM }]);
  });

  test("보내지 못한 요청은 15초 뒤 답 없음으로 끝나고 나중에 나가지 않는다", () => {
    const { hub, sockets, advance, ticket } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(a, { type: "call", callId: 4, call: { type: "accounts" } });
    advance(UNSENT_CALL_WAIT_MS);
    expect(a.replies()).toEqual([{ type: "reply", callId: 4, outcome: null, sent: false }]);
    ticket(a);
    sockets.at(-1)!.greet();
    expect(sockets.at(-1)!.sent).toHaveLength(0);
  });

  test("구독은 보이는 탭의 합집합이고, 계좌 알림은 그 계좌를 보는 탭에만 간다", () => {
    const { hub, open } = harness();
    const a = new Tab();
    const b = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [KIWOOM] });
    hub.receive(b, { type: "state", visible: true, watches: [KIWOOM, KIS] });
    const socket = open(a);
    expect(socket.sent.map((r) => r.call.type)).toEqual(["watch_account", "watch_account"]);
    socket.server({ kind: "event", type: "account", target: KIS, update: { type: "balance_changed" } });
    expect(a.events()).toHaveLength(0);
    expect(b.events()).toHaveLength(1);
    socket.server({ kind: "event", type: "session", broker: "kiwoom", state: "reconnecting" });
    expect(a.events()).toHaveLength(1);
    hub.receive(b, { type: "state", visible: false, watches: [KIWOOM, KIS] });
    expect(socket.sent.slice(2).map((r) => r.call)).toEqual([{ type: "unwatch_account", target: KIS }]);
    expect(hub.watchedTargets()).toEqual([KIWOOM]);
    hub.receive(a, { type: "bye" });
    expect(socket.sent.slice(3).map((r) => r.call)).toEqual([{ type: "unwatch_account", target: KIWOOM }]);
  });

  test("마지막 탭이 떠나거나 조용해지면 소켓을 닫는다", () => {
    const { hub, advance, open } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    const socket = open(a);
    advance(TAB_SILENCE_MS + 1);
    hub.sweep();
    expect(socket.closed).toBe(true);
    expect(hub.linkState()).toBe("closed");
  });

  test("입장권 발급이 실패하면 물러났다 다시 묻는다", () => {
    const { hub, advance } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [] });
    hub.receive(a, { type: "ticket", grant: null });
    expect(a.ticketAsks()).toBe(1);
    advance(RECONNECT_DELAYS_MS[0]);
    expect(a.ticketAsks()).toBe(2);
  });

  test("쓸려 나가는 탭의 요청에도 답하고, 숨은 탭은 오래 조용해도 바로 쓸려 나가지 않는다", () => {
    const { hub, advance, open } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: false, watches: [] });
    const socket = open(a);
    hub.receive(a, { type: "call", callId: 9, call: { type: "accounts" } });
    advance(60_000);
    hub.sweep();
    expect(socket.closed).toBe(false);
    advance(TAB_SILENCE_MS);
    hub.sweep();
    expect(a.replies()).toEqual([{ type: "reply", callId: 9, outcome: null, sent: true }]);
    expect(socket.closed).toBe(true);
  });

  test("끊긴 동안 내린 구독은 다시 붙을 때 내리고, 금고가 다시 연결하면 구독을 다시 보낸다", () => {
    const { hub, advance, open } = harness();
    const a = new Tab();
    hub.receive(a, { type: "state", visible: true, watches: [KIWOOM, KIS] });
    const first = open(a);
    first.on.close(1006);
    hub.receive(a, { type: "state", visible: true, watches: [KIWOOM] });
    advance(RECONNECT_DELAYS_MS[0]);
    const second = open(a);
    expect(second.sent.map((r) => r.call)).toEqual([
      { type: "unwatch_account", target: KIS },
      { type: "watch_account", target: KIWOOM },
    ]);
    hub.receive(a, { type: "retry" });
    expect(second.sent.slice(2).map((r) => r.call)).toEqual([{ type: "watch_account", target: KIWOOM }]);
  });
});
