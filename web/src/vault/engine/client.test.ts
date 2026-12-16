import { describe, expect, test } from "vitest";
import { parseVaultAccountId } from "../config";
import { EngineClient, type ClientControlPort, type EngineClientSink, type TabLockHandle } from "./client";
import type { ControlToWorker, WorkerToControl } from "./portProtocol";

const ACCOUNT = parseVaultAccountId("acct-A")!;
const ENDPOINTS = { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" };
const AUDIT_ORIGIN = "https://app.synthetic.test";

class FakeControlPort implements ClientControlPort {
  readonly sent: { message: ControlToWorker; transfer: Transferable[] | undefined }[] = [];
  onmessage: ((event: { readonly data: WorkerToControl }) => void) | null = null;
  started = false;
  postMessage(message: ControlToWorker, transfer?: Transferable[]): void {
    this.sent.push({ message, transfer });
  }
  start(): void {
    this.started = true;
  }
  fromWorker(data: WorkerToControl): void {
    this.onmessage?.({ data });
  }
}

function rig(options: { sharedWorker?: boolean; module?: Promise<ArrayBuffer>; accumulateModule?: Promise<ArrayBuffer>; tabLock?: () => Promise<TabLockHandle> } = {}) {
  const control = new FakeControlPort();
  const handedOff: MessagePort[] = [];
  const unavailable: string[] = [];
  const sink: EngineClientSink = {
    handOff: (port) => handedOff.push(port),
    unavailable: (reason) => unavailable.push(reason),
  };
  let opened = 0;
  let channels = 0;
  const client = new EngineClient(
    {
      openPort: options.sharedWorker === false ? null : () => {
        opened += 1;
        return control;
      },
      createChannel: () => {
        channels += 1;
        return { appPort: { tag: `app-${channels}` } as unknown as MessagePort, workerPort: { tag: `worker-${channels}` } as unknown as MessagePort };
      },
      loadModule: () => options.module ?? Promise.resolve(new ArrayBuffer(4)),
      loadAccumulateModule: options.accumulateModule ? () => options.accumulateModule! : undefined,
      endpoints: ENDPOINTS,
      auditOrigin: AUDIT_ORIGIN,
      holdTabLock: options.tabLock,
    },
    sink,
  );
  return { client, control, handedOff, unavailable, opened: () => opened };
}

describe("금고 페이지의 엔진 클라이언트(직통 포트 넘기기)", () => {
  test("SharedWorker가 없으면 불가 사유만 알리고 아무것도 열지 않는다", () => {
    const r = rig({ sharedWorker: false });
    r.client.hello(ACCOUNT);
    expect(r.unavailable).toEqual(["no_shared_worker"]);
    expect(r.handedOff).toEqual([]);
  });

  test("인사하면 탭 잠금을 먼저 잡고 워커 포트를 넘기며 앱 쪽 포트를 부모에 건넨다", async () => {
    let released = 0;
    const r = rig({ tabLock: () => Promise.resolve({ name: "tikk-engine-tab:1", release: () => { released += 1; } }) });
    r.client.hello(ACCOUNT, true, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.opened()).toBe(1);
    expect(r.control.started).toBe(true);
    expect(r.control.sent).toHaveLength(1);
    expect(r.control.sent[0]!.message).toEqual({
      type: "attach_app",
      account: ACCOUNT,
      endpoints: ENDPOINTS,
      auditOrigin: AUDIT_ORIGIN,
      claimFirst: true,
      measure: true,
      tabLock: "tikk-engine-tab:1",
    });
    expect(r.control.sent[0]!.transfer).toHaveLength(1);
    expect(r.handedOff).toHaveLength(1);
    r.client.lock();
    expect(r.control.sent.at(-1)!.message).toEqual({ type: "lock" });
    r.client.bye();
    expect(released).toBe(1);
    expect(r.control.sent.at(-1)!.message).toEqual({ type: "bye", tabLock: "tikk-engine-tab:1" });
  });

  test("모듈 요구에는 바이트를 읽어 넘기고, 읽지 못하면 load_failed를 알린다", async () => {
    const r = rig();
    r.client.hello(ACCOUNT);
    r.control.fromWorker({ type: "need_module" });
    await Promise.resolve();
    await Promise.resolve();
    expect(r.control.sent.at(-1)?.message.type).toBe("module");
    const broken = rig({ module: Promise.reject(new Error("net")) });
    broken.client.hello(ACCOUNT);
    broken.control.fromWorker({ type: "need_module" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(broken.unavailable).toEqual(["load_failed"]);
    expect(broken.control.sent.at(-1)?.message).toEqual({ type: "module_failed" });
  });

  test("모으기 모듈 요구에는 바이트를 넘기고, 실패해도 주 엔진 불가로 떨어뜨리지 않는다", async () => {
    const r = rig({ accumulateModule: Promise.resolve(new ArrayBuffer(8)) });
    r.client.hello(ACCOUNT);
    r.control.fromWorker({ type: "need_accumulate_module" });
    await Promise.resolve();
    await Promise.resolve();
    expect(r.control.sent.at(-1)?.message.type).toBe("accumulate_module");
    expect(r.unavailable).toEqual([]);

    const broken = rig({ accumulateModule: Promise.reject(new Error("net")) });
    broken.client.hello(ACCOUNT);
    broken.control.fromWorker({ type: "need_accumulate_module" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(broken.unavailable).toEqual([]);
    expect(broken.control.sent.at(-1)?.message).toEqual({ type: "accumulate_module_failed" });
  });

  test("탭 잠금을 받기 전에 작별하면 늦게 받은 잠금을 바로 놓고 워커에 붙지 않는다", async () => {
    let grant!: (handle: TabLockHandle) => void;
    let released = 0;
    const r = rig({ tabLock: () => new Promise<TabLockHandle>((resolve) => (grant = resolve)) });
    r.client.hello(ACCOUNT);
    r.client.bye();
    grant({ name: "tikk-engine-tab:1", release: () => { released += 1; } });
    await Promise.resolve();
    await Promise.resolve();
    expect(released).toBe(1);
    expect(r.control.sent.filter((sent) => sent.message.type === "attach_app")).toEqual([]);
    expect(r.handedOff).toEqual([]);
  });
});
