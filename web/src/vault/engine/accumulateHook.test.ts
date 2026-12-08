import { afterEach, describe, expect, test, vi } from "vitest";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import { registerAccumulateHook, resolveAccumulateHook, type AccumulateHost } from "./accumulateHook";
import { parseAppPortMessage, type WorkerToApp } from "./portProtocol";
import { EngineService, type AppPort, type ControlPort, type RunningEngine, type WorkerStore } from "./service";
import type { EngineCommandWire, EngineEvent, EngineOrderEvent } from "./types";

const BRIDGE = { port: 43210, ticket: "ticket-acc-1", env: "real" as const };

const SAMPLE_ORDER: SignedOrder = {
  deviceKey: "A".repeat(43),
  signedAtMs: 1_000,
  signature: "S".repeat(86),
  idempotencyKey: "acc-order-0000000001",
  command: {
    type: "place",
    target: { broker: "kis", brokerAccount: "50112233-01" },
    symbol: "005930",
    side: "buy",
    venue: "krx",
    price: { kind: "limit", price: 70_000 },
    quantity: 1,
  },
};

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

function fakeStore(): WorkerStore {
  return {
    keys: async () => [{ broker: "kis", label: "한투 계좌", appKey: "KIS-KEY", appSecret: "KIS-SEC", accountNo: "50112233-01" }],
    engineDisabledKeys: async () => [],
    saveEngineDisabledKeys: async () => undefined,
    engineOrderSwitch: async () => ({ enabled: true, signedAtMs: 1 }),
    saveEngineOrderSwitch: async () => undefined,
    dropOrderJournal: async () => undefined,
  };
}

function makeRig(accumulate?: (host: AccumulateHost) => ReturnType<NonNullable<ReturnType<typeof resolveAccumulateHook>>>) {
  const commands: EngineCommandWire[] = [];
  let emitEvent!: (event: EngineEvent) => void;
  const engine: RunningEngine = {
    command: (command) => commands.push(command),
    setKisBridge: () => undefined,
    dispose: () => undefined,
  };
  const service = new EngineService({
    now: () => 1_000,
    setTimer: () => 1,
    clearTimer: () => undefined,
    ownEngine: async () => true,
    openStore: async () => fakeStore(),
    createAudit: () => ({
      intent: async () => ({ kind: "recorded", ledger: { version: 2, open: [], claimed: [] } }),
      sendStarted: async () => "marked",
      result: async () => ({ kind: "recorded", result: { result: "accepted", orderNo: "KIS-900" }, ledger: { version: 3, open: [], claimed: ["1"] } }),
      ledger: async () => ({ version: 1, open: [], claimed: [], results: [] }),
      switchChanged: async () => true,
      diagnostic: async () => true,
    }),
    accumulate: accumulate ?? null,
    startEngine: async (_bytes, _endpoints, onEvent) => {
      emitEvent = (event) => onEvent(event);
      return engine;
    },
  });
  return { service, commands, emit: (event: EngineEvent | EngineOrderEvent) => emitEvent(event) };
}

afterEach(() => {
  registerAccumulateHook(null);
});

describe("워커 모으기 등록 자리(빈 훅)와 저장된 계좌번호 전파", () => {
  test("기본 모으기 훅은 비어 있고, 등록한 팩토리를 resolveAccumulateHook으로 돌려준다", () => {
    expect(resolveAccumulateHook()).toBeNull();
    const factory = vi.fn(() => ({}));
    registerAccumulateHook(factory);
    expect(resolveAccumulateHook()).toBe(factory);
    registerAccumulateHook(null);
    expect(resolveAccumulateHook()).toBeNull();
  });

  test("parseAppPortMessage는 accumulate 메시지의 action을 경계에서 검증한다", () => {
    expect(parseAppPortMessage({ type: "accumulate", id: 3, action: "status" })).toEqual({ type: "accumulate", id: 3, action: "status" });
    expect(parseAppPortMessage({ type: "accumulate", id: 4, action: "rules.sync", payload: { n: 1 } })).toEqual({
      type: "accumulate",
      id: 4,
      action: "rules.sync",
      payload: { n: 1 },
    });
    expect(parseAppPortMessage({ type: "accumulate", id: 5, action: "" })).toEqual({ type: "unknown", id: 5 });
    expect(parseAppPortMessage({ type: "accumulate", id: 6, action: "bad space" })).toEqual({ type: "unknown", id: 6 });
  });

  test("빈 훅 상태에서는 accumulate 요청을 unsupported로 거절하고 저장된 한투 계좌번호는 key_account로 전파한다", async () => {
    const { service } = makeRig(undefined);
    const messages: WorkerToApp[] = [];
    const control: ControlPort = { postMessage: vi.fn() };
    const appPort: AppPort = { postMessage: (msg) => messages.push(msg) };

    await service.receiveControl(
      control,
      {
        type: "attach_app",
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://tikk.trading",
        place: "app",
        kisBridge: BRIDGE,
      },
      appPort,
    );
    await service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(4) });
    await settle();

    expect(messages.some((msg) => msg.type === "event" && msg.event.type === "key_account" && msg.event.account === "50112233-01")).toBe(true);

    await service.receiveApp(appPort, { type: "accumulate", id: 10, action: "status" });
    expect(messages).toContainEqual({ type: "failed", id: 10, code: "unsupported" });
  });

  test("등록된 모으기 훅은 수명주기·키 주인·조회·주문·메시지·리플레이를 워커 안에서 연결한다", async () => {
    let hostRef: AccumulateHost | null = null;
    const events: string[] = [];
    const { service, commands, emit } = makeRig((host) => {
      hostRef = host;
      return {
        onReady: () => events.push(`ready:${host.place()}`),
        onKeysChanged: (keys) => events.push(`keys:${keys.length}`),
        onKeyOwnerChanged: (id, owned) => events.push(`owner:${id.length}:${owned}`),
        onOrderEvent: (event) => events.push(`order:${event.type}`),
        onLocked: () => events.push("locked"),
        replay: () => [{ kind: "snapshot", active: true }],
        onMessage: async (action, payload) => ({ action, payload, keys: host.keys().length }),
      };
    });
    const messages: WorkerToApp[] = [];
    const control: ControlPort = { postMessage: vi.fn() };
    const appPort: AppPort = { postMessage: (msg) => messages.push(msg) };

    await service.receiveControl(
      control,
      {
        type: "attach_app",
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://tikk.trading",
        place: "app",
        kisBridge: BRIDGE,
      },
      appPort,
    );
    await service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(4) });
    await settle();

    expect(hostRef).not.toBeNull();
    const host = hostRef!;
    expect(host.auditOrigin).toBe("https://tikk.trading");
    expect(host.place()).toBe("app");
    expect(host.keys()).toHaveLength(1);
    const keyId = host.keys()[0]!.id;
    expect(host.accountOf(keyId)).toBe("50112233-01");
    expect(events).toContain("ready:app");
    expect(messages).toContainEqual({ type: "accumulate_event", event: { kind: "snapshot", active: true } });

    await service.receiveApp(appPort, { type: "command", id: 1, command: { type: "key_owner", id: keyId, owned: true } });
    expect(host.isKeyOwned(keyId)).toBe(true);
    expect(events).toContain(`owner:${keyId.length}:true`);

    await service.receiveApp(appPort, { type: "accumulate", id: 2, action: "ping", payload: { ok: true } });
    await settle();
    expect(messages).toContainEqual({ type: "accumulate_result", id: 2, payload: { action: "ping", payload: { ok: true }, keys: 1 } });

    host.broadcast({ kind: "tick" });
    expect(messages).toContainEqual({ type: "accumulate_event", event: { kind: "tick" } });

    const queryPromise = host.query({ broker: "kis", brokerAccount: "50112233-01" }, { type: "balance" });
    const queryCmd = commands.find((cmd) => cmd.type === "query_account") as Extract<EngineCommandWire, { type: "query_account" }>;
    expect(queryCmd).toBeDefined();
    emit({ type: "account_query_result", request: queryCmd.request, outcome: { status: "ok", reply: { type: "balance", balance: { purchaseWon: 100, evaluationWon: 110, profitWon: 10 } } } });
    expect(await queryPromise).toEqual({ status: "ok", reply: { type: "balance", balance: { purchaseWon: 100, evaluationWon: 110, profitWon: 10 } } });

    const orderPromise = host.placeOrder(SAMPLE_ORDER);
    await settle();
    emit({ type: "order_result", key: SAMPLE_ORDER.idempotencyKey, outcome: { status: "ok", reply: { type: "order_accepted", orderNo: "KIS-900", duplicate: false } } });
    expect(await orderPromise).toEqual({
      key: SAMPLE_ORDER.idempotencyKey,
      outcome: { status: "ok", reply: { type: "order_accepted", orderNo: "KIS-900", duplicate: false } },
    });

    await service.receiveControl(control, { type: "lock" });
    expect(events).toContain("locked");
  });

  test("host.loadWasm은 제어 포트에 need_accumulate_module을 요청하고 실패 시 다음 제어 포트로 이어 받는다", async () => {
    let hostRef: AccumulateHost | null = null;
    const { service } = makeRig((host) => {
      hostRef = host;
      return {};
    });
    const controlA = { sent: [] as unknown[], postMessage(msg: unknown) { this.sent.push(msg); } };
    const controlB = { sent: [] as unknown[], postMessage(msg: unknown) { this.sent.push(msg); } };
    const appPortA: AppPort = { postMessage: () => undefined };
    const appPortB: AppPort = { postMessage: () => undefined };

    await service.receiveControl(
      controlA,
      { type: "attach_app", endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" }, auditOrigin: "https://tikk.trading", place: "app" },
      appPortA,
    );
    await service.receiveControl(controlA, { type: "module", bytes: new ArrayBuffer(4) });
    await service.receiveControl(
      controlB,
      { type: "attach_app", endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" }, auditOrigin: "https://tikk.trading", place: "app" },
      appPortB,
    );
    await settle();

    const loading = hostRef!.loadWasm!();
    expect(controlA.sent).toContainEqual({ type: "need_accumulate_module" });
    await service.receiveControl(controlA, { type: "accumulate_module_failed" });
    expect(controlB.sent).toContainEqual({ type: "need_accumulate_module" });
    const expected = new ArrayBuffer(12);
    await service.receiveControl(controlB, { type: "accumulate_module", bytes: expected });
    expect((await loading).byteLength).toBe(12);
  });

  test("F3: EngineService.load는 비동기 engineOrderSwitch 조회 완료 뒤에 accumulate.onReady를 부르고 claimFirst 선점 대기를 알린다", async () => {
    let resolveSwitch!: (value: { enabled: boolean; signedAtMs: number }) => void;
    let readyCalled = false;
    let switchOnAtReady: boolean | null = null;
    let pendingAtReady: boolean | null = null;
    let hostRef: AccumulateHost | null = null;
    const store: WorkerStore = {
      ...fakeStore(),
      engineOrderSwitch: () =>
        new Promise((resolve) => {
          resolveSwitch = resolve;
        }),
    };
    const service = new EngineService({
      now: () => 1_000,
      setTimer: () => 1,
      clearTimer: () => undefined,
      ownEngine: async () => true,
      openStore: async () => store,
      createAudit: () => ({
        intent: async () => ({ kind: "recorded", ledger: { version: 2, open: [], claimed: [] } }),
        sendStarted: async () => "marked",
        result: async () => ({ kind: "recorded", result: { result: "accepted", orderNo: "KIS-900" }, ledger: { version: 3, open: [], claimed: ["1"] } }),
        ledger: async () => ({ version: 1, open: [], claimed: [], results: [] }),
        switchChanged: async () => true,
        diagnostic: async () => true,
      }),
      accumulate: (host) => {
        hostRef = host;
        return {
          onReady: () => {
            readyCalled = true;
            switchOnAtReady = host.orderSwitchOn();
            const firstKey = host.keys()[0]?.id;
            pendingAtReady = firstKey ? host.isKeyOwnershipPending(firstKey) : null;
          },
        };
      },
      startEngine: async () => ({ command: () => undefined, setKisBridge: () => undefined, dispose: () => undefined }),
    });
    const control: ControlPort = { postMessage: vi.fn() };
    const appPort: AppPort = { postMessage: vi.fn() };

    await service.receiveControl(
      control,
      {
        type: "attach_app",
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://tikk.trading",
        claimFirst: true,
        place: "app",
        kisBridge: BRIDGE,
      },
      appPort,
    );
    const loading = service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(4) });
    await vi.waitFor(() => expect(resolveSwitch).toBeTypeOf("function"));

    expect(readyCalled).toBe(false);
    resolveSwitch({ enabled: true, signedAtMs: 500 });
    await loading;

    expect(readyCalled).toBe(true);
    expect(switchOnAtReady).toBe(true);
    expect(pendingAtReady).toBe(true);
    const keyId = hostRef!.keys()[0]!.id;
    await service.receiveApp(appPort, { type: "command", command: { type: "key_owner", id: keyId, owned: true } });
    expect(hostRef!.isKeyOwnershipPending(keyId)).toBe(false);
    expect(hostRef!.isKeyOwned(keyId)).toBe(true);
  });

  test("F18: 키움 키는 기동·잠금해제 뒤 key_account 도착 전까지 isKeyAccountPending=true이고 차단 시 false와 재평가를 알린다", async () => {
    let hostRef: AccumulateHost | null = null;
    let keysChangedCount = 0;
    let emitEvent!: (event: EngineEvent) => void;
    const store: WorkerStore = {
      ...fakeStore(),
      keys: async () => [{ broker: "kiwoom", label: "키움 계좌", appKey: "KW-KEY", appSecret: "KW-SEC" }],
    };
    const service = new EngineService({
      now: () => 1_000,
      setTimer: () => 1,
      clearTimer: () => undefined,
      ownEngine: async () => true,
      openStore: async () => store,
      createAudit: () => ({
        intent: async () => ({ kind: "recorded", ledger: { version: 2, open: [], claimed: [] } }),
        sendStarted: async () => "marked",
        result: async () => ({ kind: "recorded", result: { result: "accepted", orderNo: "KW-900" }, ledger: { version: 3, open: [], claimed: ["1"] } }),
        ledger: async () => ({ version: 1, open: [], claimed: [], results: [] }),
        switchChanged: async () => true,
        diagnostic: async () => true,
      }),
      accumulate: (host) => {
        hostRef = host;
        return {
          onKeysChanged: () => {
            keysChangedCount += 1;
          },
        };
      },
      startEngine: async (_bytes, _endpoints, onEvent) => {
        emitEvent = (event) => onEvent(event);
        return { command: () => undefined, setKisBridge: () => undefined, dispose: () => undefined };
      },
    });
    const control: ControlPort = { postMessage: vi.fn() };
    const appPort: AppPort = { postMessage: vi.fn() };

    await service.receiveControl(
      control,
      {
        type: "attach_app",
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://tikk.trading",
        claimFirst: true,
        place: "app",
        kisBridge: BRIDGE,
      },
      appPort,
    );
    await service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(4) });
    const keyId = hostRef!.keys()[0]!.id;

    emitEvent({ type: "key", key: keyId, view: { type: "disabled" } });
    await service.receiveApp(appPort, { type: "command", command: { type: "key_owner", id: keyId, owned: true } });
    expect(hostRef!.accountOf(keyId)).toBeNull();
    expect(hostRef!.isKeyOwnershipPending(keyId)).toBe(false);
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(true);

    const beforeAccount = keysChangedCount;
    emitEvent({ type: "key_account", key: keyId, account: "1234567890" });
    expect(hostRef!.accountOf(keyId)).toBe("1234567890");
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(false);
    expect(keysChangedCount).toBe(beforeAccount + 1);

    await service.receiveControl(control, { type: "lock" });
    const reopenApp: AppPort = { postMessage: vi.fn() };
    await service.receiveControl(
      control,
      {
        type: "attach_app",
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://tikk.trading",
        claimFirst: true,
        place: "app",
        kisBridge: BRIDGE,
      },
      reopenApp,
    );
    await service.receiveApp(reopenApp, { type: "command", command: { type: "key_owner", id: keyId, owned: true } });
    expect(hostRef!.accountOf(keyId)).toBeNull();
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(true);

    const beforeBlocked = keysChangedCount;
    emitEvent({ type: "key", key: keyId, view: { type: "blocked", reason: "token_rejected", sinceMs: 2_000 } });
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(false);
    expect(keysChangedCount).toBe(beforeBlocked + 1);

    emitEvent({ type: "key", key: keyId, view: { type: "issuing" } });
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(true);
    const beforeWaiting = keysChangedCount;
    emitEvent({ type: "key", key: keyId, view: { type: "waiting" } });
    expect(hostRef!.isKeyAccountPending(keyId)).toBe(false);
    expect(keysChangedCount).toBe(beforeWaiting + 1);
  });
});
