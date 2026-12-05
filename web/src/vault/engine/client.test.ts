import { describe, expect, test } from "vitest";
import { EngineClient, type ClientPort, type EngineClientSink } from "./client";
import type { PageToWorker, WorkerKey, WorkerToPage } from "./portProtocol";
import type { EngineAppEvent, EngineMarketData } from "./types";

const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const KEY: WorkerKey = { id: "A".repeat(43), key: { broker: "kiwoom", label: "k", appKey: "SYNTH-APPKEY", appSecret: "SYNTH-SECRET" }, disabled: false };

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

function rig(options: { sharedWorker?: boolean; module?: Promise<ArrayBuffer> } = {}) {
  const port = new FakePort();
  const log: string[] = [];
  const sink: EngineClientSink = {
    ready: () => log.push("ready"),
    unavailable: (reason) => log.push(`unavailable:${reason}`),
    event: (event: EngineAppEvent) => log.push(`event:${event.type}`),
    market: (data: readonly EngineMarketData[]) => log.push(`market:${data.length}`),
    orderEvent: (event) => log.push(`order:${event.type}`),
  };
  let opened = 0;
  const client = new EngineClient({ openPort: options.sharedWorker === false ? null : () => { opened += 1; return port; }, loadModule: () => options.module ?? Promise.resolve(new ArrayBuffer(4)), endpoints: ENDPOINTS }, sink);
  return { client, port, log, opened: () => opened };
}

describe("금고 페이지의 엔진 클라이언트 주문 길", () => {
  test("주문 명령은 order 메시지로 보내고 주문 사건은 싱크로 넘긴다", () => {
    const r = rig();
    r.client.hello();
    r.client.order({ type: "set_order_switch", enabled: true, signedAtMs: 5 });
    expect(r.port.sent.at(-1)).toEqual({ type: "order", command: { type: "set_order_switch", enabled: true, signedAtMs: 5 } });
    r.port.fromWorker({ type: "order_event", event: { type: "order_switch", enabled: true } });
    expect(r.log).toEqual(["order:order_switch"]);
  });
});

describe("금고 페이지의 엔진 클라이언트", () => {
  test("SharedWorker가 없으면 불가 사유만 알리고 아무것도 열지 않는다", () => {
    const r = rig({ sharedWorker: false });
    r.client.hello();
    expect(r.log).toEqual(["unavailable:no_shared_worker"]);
    expect(r.client.isArmed).toBe(false);
  });

  test("인사하면 포트를 한 번만 열고 엔드포인트를 실어 보낸다", () => {
    const r = rig();
    r.client.hello();
    r.client.hello();
    expect(r.opened()).toBe(1);
    expect(r.port.started).toBe(true);
    expect(r.port.sent).toEqual([{ type: "hello", endpoints: ENDPOINTS }, { type: "hello", endpoints: ENDPOINTS }]);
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

  test("준비되면 알리고 마지막 키 목록을 다시 보낸다. 잠그면 키를 비우고 더 보내지 않는다", () => {
    const r = rig();
    r.client.hello();
    r.client.syncKeys([KEY]);
    r.port.fromWorker({ type: "ready" });
    expect(r.log).toEqual(["ready"]);
    expect(r.port.sent.at(-1)).toEqual({ type: "keys", keys: [KEY] });
    r.client.lock();
    expect(r.port.sent.at(-1)).toEqual({ type: "lock" });
    const count = r.port.sent.length;
    r.client.syncKeys([KEY]);
    expect(r.port.sent).toHaveLength(count);
    r.client.hello();
    r.port.fromWorker({ type: "ready" });
    expect(r.port.sent.at(-1)).toEqual({ type: "keys", keys: [KEY] });
  });

  test("워커의 이벤트·시세·불가 사유를 그대로 싱크에 넘기고, 페이지가 떠나면 bye를 보낸다", () => {
    const r = rig();
    r.client.hello();
    r.port.fromWorker({ type: "event", event: { type: "key", key: "K", view: { type: "ready" } } });
    r.port.fromWorker({ type: "market", data: [{ type: "program", symbol: "005930", rows: [] }] });
    r.port.fromWorker({ type: "unavailable", reason: "other_engine" });
    expect(r.log).toEqual(["event:key", "market:1", "unavailable:other_engine"]);
    r.client.bye();
    expect(r.port.sent.at(-1)).toEqual({ type: "bye" });
  });
});
