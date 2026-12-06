import { describe, expect, test } from "vitest";
import { EngineClient, type ClientPort, type EngineClientSink, type TabLockHandle } from "./client";
import type { PageToWorker, WorkerToPage } from "./portProtocol";
import type { EngineAppEvent, EngineMarketData } from "./types";

const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const AUDIT_ORIGIN = "https://app.synthetic.test";

class FakePort implements ClientPort {
  readonly sent: PageToWorker[] = [];
  onmessage: ((event: { readonly data: WorkerToPage }) => void) | null = null;
  started = false;
  postMessage(message: PageToWorker): void {
    this.sent.push(message);
  }
  start(): void {
    this.started = true;
  }
  fromWorker(data: WorkerToPage): void {
    this.onmessage?.({ data });
  }
}

function rig(options: { sharedWorker?: boolean; module?: Promise<ArrayBuffer>; tabLock?: () => Promise<TabLockHandle> } = {}) {
  const port = new FakePort();
  const log: string[] = [];
  const sink: EngineClientSink = {
    ready: () => log.push("ready"),
    locked: () => log.push("locked"),
    unavailable: (reason) => log.push(`unavailable:${reason}`),
    keys: (keys) => log.push(`keys:${keys.length}`),
    event: (event: EngineAppEvent) => log.push(`event:${event.type}`),
    market: (data: readonly EngineMarketData[]) => log.push(`market:${data.length}`),
    orderEvent: (event) => log.push(`order:${event.type}`),
    orderResult: (id, key, outcome) => log.push(`order_result:${id}:${key}:${outcome.status}`),
    queryResult: (id, outcome) => log.push(`query_result:${id}:${outcome.status}`),
    done: (id) => log.push(`done:${id}`),
    failed: (id, code) => log.push(`failed:${id}:${code}`),
  };
  let opened = 0;
  const client = new EngineClient(
    {
      openPort: options.sharedWorker === false ? null : () => {
        opened += 1;
        return port;
      },
      loadModule: () => options.module ?? Promise.resolve(new ArrayBuffer(4)),
      endpoints: ENDPOINTS,
      auditOrigin: AUDIT_ORIGIN,
      holdTabLock: options.tabLock,
    },
    sink,
  );
  return { client, port, log, opened: () => opened };
}

describe("금고 페이지의 엔진 클라이언트", () => {
  test("SharedWorker가 없으면 불가 사유만 알리고 아무것도 열지 않는다", () => {
    const r = rig({ sharedWorker: false });
    r.client.hello();
    expect(r.log).toEqual(["unavailable:no_shared_worker"]);
    expect(r.client.isArmed).toBe(false);
  });

  test("인사하면 포트를 한 번만 열고 엔드포인트·감사 출처·탭 잠금을 실어 보낸다", async () => {
    let released = 0;
    const r = rig({ tabLock: () => Promise.resolve({ name: "tikk-engine-tab:1", release: () => { released += 1; } }) });
    r.client.hello();
    await Promise.resolve();
    await Promise.resolve();
    r.client.hello(true);
    expect(r.opened()).toBe(1);
    expect(r.port.started).toBe(true);
    expect(r.port.sent).toEqual([
      { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, tabLock: "tikk-engine-tab:1" },
      { type: "hello", endpoints: ENDPOINTS, auditOrigin: AUDIT_ORIGIN, claimFirst: true, tabLock: "tikk-engine-tab:1" },
    ]);
    r.client.bye();
    expect(released).toBe(1);
    expect(r.port.sent.at(-1)).toEqual({ type: "bye" });
  });

  test("모듈 요구에는 바이트를 읽어 넘기고, 읽지 못하면 load_failed를 알린다", async () => {
    const r = rig();
    r.client.hello();
    r.port.fromWorker({ type: "need_module" });
    await Promise.resolve();
    await Promise.resolve();
    expect(r.port.sent.at(-1)?.type).toBe("module");
    const broken = rig({ module: Promise.reject(new Error("net")) });
    broken.client.hello();
    broken.port.fromWorker({ type: "need_module" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(broken.log).toEqual(["unavailable:load_failed"]);
  });

  test("워커의 키 목록·사건·시세·주문 답·조회 답·잠금 알림을 그대로 싱크에 넘긴다", () => {
    const r = rig();
    r.client.hello();
    r.client.orderSwitch(1, { deviceKey: "D", enabled: true, signedAtMs: 5, signature: "S" });
    r.client.query(2, { broker: "kiwoom", brokerAccount: "5000000100" }, { type: "balance" });
    expect(r.port.sent.slice(-2).map((message) => message.type)).toEqual(["order_switch", "query"]);
    r.port.fromWorker({ type: "ready" });
    r.port.fromWorker({ type: "keys", keys: [{ id: "A".repeat(43), broker: "kiwoom", alias: "주", disabled: false }] });
    r.port.fromWorker({ type: "event", event: { type: "key", key: "K", view: { type: "ready" } } });
    r.port.fromWorker({ type: "market", data: [{ type: "program", symbol: "005930", rows: [] }] });
    r.port.fromWorker({ type: "order_event", event: { type: "order_switch", enabled: true } });
    r.port.fromWorker({ type: "order_result", id: 3, key: "k", outcome: { status: "ok", reply: { type: "done" } } });
    r.port.fromWorker({ type: "query_result", id: 2, outcome: { status: "ok", reply: { type: "done" } } });
    r.port.fromWorker({ type: "done", id: 1 });
    r.port.fromWorker({ type: "failed", id: 4, code: "rejected" });
    r.port.fromWorker({ type: "locked" });
    expect(r.client.isArmed).toBe(false);
    expect(r.log).toEqual(["ready", "keys:1", "event:key", "market:1", "order:order_switch", "order_result:3:k:ok", "query_result:2:ok", "done:1", "failed:4:rejected", "locked"]);
  });
});
