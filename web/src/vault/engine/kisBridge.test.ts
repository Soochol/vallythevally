import { describe, expect, test, vi } from "vitest";
import { parseCommand, ENGINE_VERSION } from "../protocol";
import { parseVaultAccountId } from "../config";
import { EngineHost } from "./host";
import { engineKeySet } from "./keys";
import {
  buildKisHttpRequest,
  isKisOrderPath,
  KIS_BRIDGE_TICKET_HEADER,
  KIS_BRIDGE_WS_PROTOCOL_PREFIX,
  kisBridgeProbeUrl,
  kisBridgeRestUrl,
  kisBridgeWsTarget,
  kisNextPageKey,
  parseKisBridgeConfig,
  type KisBridgeConfig,
} from "./kisBridge";
import { engineSyncOf } from "./orderLedger";
import { workerScriptUrl } from "./page";
import { EngineService, type AppPort, type ControlPort, type RunningEngine, type WorkerStore } from "./service";
import { FakeClock, makeRig } from "./testkit";
import type { EngineCommandWire, EngineOutput } from "./types";

const BRIDGE: KisBridgeConfig = { port: 43210, ticket: "SYNTH-TICKET-abc_123" };

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

describe("한투 다리 운반 규칙", () => {
  test("포트·입장권·환경 형식을 경계에서 검증한다", () => {
    expect(parseKisBridgeConfig({ port: 43210, ticket: "abc_123-XYZ.9" })).toEqual({ port: 43210, ticket: "abc_123-XYZ.9" });
    expect(parseKisBridgeConfig({ port: 43210, ticket: "abc", env: "mock" })).toEqual({ port: 43210, ticket: "abc", env: "mock" });
    expect(parseKisBridgeConfig({ port: 0, ticket: "abc" })).toBeNull();
    expect(parseKisBridgeConfig({ port: 70000, ticket: "abc" })).toBeNull();
    expect(parseKisBridgeConfig({ port: 43210, ticket: "" })).toBeNull();
    expect(parseKisBridgeConfig({ port: 43210, ticket: "has space" })).toBeNull();
    expect(parseKisBridgeConfig({ port: 43210, ticket: "abc", env: "other" })).toBeNull();
    expect(parseCommand({ type: "shell_bridge", id: 3, port: 43210, ticket: "tok_1" })).toEqual({
      type: "shell_bridge",
      id: 3,
      port: 43210,
      ticket: "tok_1",
    });
    expect(parseCommand({ type: "shell_bridge", id: 4, port: 0, ticket: "tok_1" })).toEqual({ type: "unknown", id: 4 });
    expect(parseCommand({ type: "engine_hello", id: 5, version: ENGINE_VERSION, place: "app" })).toEqual({
      type: "engine_hello",
      id: 5,
      version: ENGINE_VERSION,
      place: "app",
    });
  });

  test("REST·WS·탐침 주소와 요청 헤더·메서드·연속 헤더를 구성한다", () => {
    expect(kisBridgeRestUrl(BRIDGE, "/oauth2/tokenP")).toBe("http://127.0.0.1:43210/kis/real/rest/oauth2/tokenP");
    expect(kisBridgeRestUrl({ ...BRIDGE, env: "mock" }, "/uapi/test")).toBe("http://127.0.0.1:43210/kis/mock/rest/uapi/test");
    expect(kisBridgeProbeUrl(BRIDGE)).toBe("http://127.0.0.1:43210/kis/real/rest/oauth2/tokenP");
    expect(kisBridgeWsTarget(BRIDGE)).toEqual({
      url: "ws://127.0.0.1:43210/kis/real/ws",
      protocols: [`${KIS_BRIDGE_WS_PROTOCOL_PREFIX}${BRIDGE.ticket}`],
    });

    const getReq = buildKisHttpRequest(BRIDGE, {
      id: 1,
      broker: "kis",
      method: "GET",
      path: "/uapi/domestic-stock/v1/trading/inquire-balance?CANO=50012356",
      apiId: "TTTC8434R",
      token: "TOK",
      headers: [
        { name: "authorization", value: "Bearer TOK" },
        { name: "tr_id", value: "TTTC8434R" },
      ],
      body: "",
    });
    expect(getReq.method).toBe("GET");
    expect(getReq.body).toBeUndefined();
    expect(getReq.headers).toEqual({
      [KIS_BRIDGE_TICKET_HEADER]: BRIDGE.ticket,
      authorization: "Bearer TOK",
      tr_id: "TTTC8434R",
    });

    const postReq = buildKisHttpRequest(BRIDGE, {
      id: 2,
      broker: "kis",
      method: "POST",
      path: "/oauth2/tokenP",
      apiId: "oauth2_token",
      token: null,
      body: '{"grant_type":"client_credentials"}',
    });
    expect(postReq.method).toBe("POST");
    expect(postReq.body).toBe('{"grant_type":"client_credentials"}');
    expect(postReq.headers["content-type"]).toBe("application/json;charset=UTF-8");
    expect(postReq.headers[KIS_BRIDGE_TICKET_HEADER]).toBe(BRIDGE.ticket);

    expect(kisNextPageKey(new Headers({ tr_cont: "M" }))).toBe("M");
    expect(kisNextPageKey(new Headers({ tr_cont: "   " }))).toBeNull();
    expect(isKisOrderPath("/uapi/domestic-stock/v1/trading/order-cash")).toBe(true);
    expect(isKisOrderPath("/uapi/domestic-stock/v1/trading/order-credit")).toBe(true);
    expect(isKisOrderPath("/uapi/domestic-stock/v1/trading/order-rvsecncl?x=1")).toBe(true);
    expect(isKisOrderPath("/uapi/domestic-stock/v1/trading/inquire-balance")).toBe(false);
  });

  test("앱 전용 금고 경로(/app/vault.html)에서 워커 스크립트 경로도 /app/assets/*로 바꾼다", () => {
    const base = new URL("https://vault.retrading.io/assets/worker-abc.js");
    expect(workerScriptUrl(base, "/vault.html").toString()).toBe("https://vault.retrading.io/assets/worker-abc.js");
    expect(workerScriptUrl(base, "/app/vault.html").toString()).toBe("https://vault.retrading.io/app/assets/worker-abc.js");
    expect(workerScriptUrl(new URL("https://vault.retrading.io/app/assets/worker-abc.js"), "/app/vault.html").toString()).toBe(
      "https://vault.retrading.io/app/assets/worker-abc.js",
    );
  });
});

describe("EngineHost 한투 다리 실행", () => {
  test("한투 REST·WS 출력을 루프백 다리로 보내고 tr_cont·주문 경로 오류 단계를 엔진에 돌려준다", async () => {
    const rig = makeRig();
    const responses: Array<Promise<{ status: number; headers?: Headers; text(): Promise<string> }>> = [
      Promise.resolve({ status: 200, headers: new Headers({ tr_cont: "M" }), text: () => Promise.resolve('{"rt_cd":"0"}') }),
      Promise.reject(new TypeError("network reset")),
      Promise.reject(new TypeError("network reset")),
      Promise.reject(new TypeError("network reset")),
    ];
    const host = new EngineHost({ ...rig.deps(() => responses.shift()!), bridges: { kis: BRIDGE, toss: null } }, () => undefined, () => undefined);
    const outputs: EngineOutput[] = [
      {
        type: "http",
        value: {
          id: 10,
          broker: "kis",
          method: "GET",
          path: "/uapi/domestic-stock/v1/trading/inquire-balance?CANO=50012356",
          apiId: "TTTC8434R",
          token: "TOK",
          headers: [{ name: "tr_id", value: "TTTC8434R" }],
          body: "",
        },
      },
      {
        type: "http",
        value: {
          id: 11,
          broker: "kis",
          method: "POST",
          path: "/uapi/domestic-stock/v1/trading/order-cash",
          apiId: "TTTC0012U",
          token: "TOK",
          headers: [{ name: "tr_id", value: "TTTC0012U" }],
          body: '{"PDNO":"005930"}',
          orderKey: "ord-1",
        },
      },
      {
        type: "http",
        value: {
          id: 13,
          broker: "kis",
          method: "POST",
          path: "/uapi/domestic-stock/v1/trading/order-credit",
          apiId: "TTTC0052U",
          token: "TOK",
          headers: [{ name: "tr_id", value: "TTTC0052U" }],
          body: '{"PDNO":"005930"}',
          orderKey: "ord-2",
        },
      },
      {
        type: "http",
        value: {
          id: 12,
          broker: "kis",
          method: "GET",
          path: "/uapi/domestic-stock/v1/trading/inquire-psbl-order",
          apiId: "TTTC8908R",
          token: "TOK",
          headers: [{ name: "tr_id", value: "TTTC8908R" }],
          body: "",
        },
      },
      { type: "ws_open", value: { key: "KIS-1", broker: "kis" } },
    ];
    rig.engine.reply(outputs);
    host.dispatch({ type: "tick" });
    await settle();

    expect(rig.fetched[0]!.url).toBe("http://127.0.0.1:43210/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance?CANO=50012356");
    expect(rig.fetched[0]!.init.method).toBe("GET");
    expect(rig.fetched[0]!.init.body).toBeUndefined();
    expect(rig.fetched[0]!.init.headers[KIS_BRIDGE_TICKET_HEADER]).toBe(BRIDGE.ticket);

    expect(rig.sockets[0]!.url).toBe("ws://127.0.0.1:43210/kis/real/ws");
    expect(rig.sockets[0]!.protocols).toEqual([`${KIS_BRIDGE_WS_PROTOCOL_PREFIX}${BRIDGE.ticket}`]);

    const httpInputs = rig.engine.inputs
      .filter((item) => item.input.type === "http")
      .map((item) => item.input.value as { id: number; result: unknown })
      .sort((a, b) => a.id - b.id);
    expect(httpInputs).toEqual([
      { id: 10, result: { type: "answered", status: 200, body: '{"rt_cd":"0"}', nextKey: "M" } },
      { id: 11, result: { type: "failed", stage: "await_response", timedOut: false } },
      { id: 12, result: { type: "failed", stage: "connect", timedOut: false } },
      { id: 13, result: { type: "failed", stage: "await_response", timedOut: false } },
    ]);
  });

  test("다리가 없으면 한투 호출을 즉시 실패 처리하고 setBridges로 능력을 켠다", async () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => Promise.resolve({ status: 200, text: () => Promise.resolve("{}") })), () => undefined, () => undefined);
    rig.engine.reply([
      { type: "http", value: { id: 1, broker: "kis", method: "POST", path: "/oauth2/tokenP", apiId: "oauth2_token", token: null, body: "{}" } },
      { type: "ws_open", value: { key: "KIS-1", broker: "kis" } },
    ]);
    host.dispatch({ type: "tick" });
    await settle();

    expect(rig.fetched).toHaveLength(0);
    expect(rig.sockets).toHaveLength(0);
    expect(rig.engine.inputs.map((item) => item.input)).toContainEqual({ type: "http", value: { id: 1, result: { type: "failed", stage: "connect", timedOut: false } } });
    expect(rig.engine.inputs.map((item) => item.input)).toContainEqual({ type: "ws_closed", value: { key: "KIS-1" } });

    host.setBridges({ kis: BRIDGE, toss: null });
    expect(rig.engine.inputs.at(-1)!.input).toEqual({ type: "command", value: { type: "set_host_capabilities", kis: true, toss: false } });
  });

  test("토스 다리가 켜지면 토스 REST·WS 호출을 /toss 경로와 이중 서브프로토콜로 전달한다", async () => {
    const rig = makeRig();
    const tossBridge = { port: 43210, ticket: "toss-ticket-01" };
    const host = new EngineHost(
      {
        ...rig.deps(() => Promise.resolve({ status: 200, text: () => Promise.resolve('{"access_token":"TOK-T"}') })),
        bridges: { kis: null, toss: tossBridge },
      },
      () => undefined,
      () => undefined,
    );
    rig.engine.reply([
      {
        type: "http",
        value: {
          id: 21,
          broker: "toss",
          method: "POST",
          path: "/api/v1/orders",
          apiId: "toss_place_order",
          token: "TOK-T",
          headers: [
            { name: "Authorization", value: "Bearer TOK-T" },
            { name: "x-tossinvest-account", value: "3" },
          ],
          body: '{"symbol":"005930"}',
        },
      },
      { type: "ws_open", value: { key: "TOSS-1", broker: "toss", token: "TOK-T" } },
    ]);
    host.dispatch({ type: "tick" });
    await settle();

    expect(rig.fetched).toHaveLength(1);
    expect(rig.fetched[0]!.url).toBe("http://127.0.0.1:43210/toss/rest/api/v1/orders");
    expect(rig.fetched[0]!.init).toMatchObject({
      method: "POST",
      headers: {
        "x-tikk-bridge-ticket": "toss-ticket-01",
        Authorization: "Bearer TOK-T",
        "x-tossinvest-account": "3",
        "content-type": "application/json",
      },
      body: '{"symbol":"005930"}',
    });
    expect(rig.sockets).toHaveLength(1);
    expect(rig.sockets[0]!.url).toBe("ws://127.0.0.1:43210/toss/ws");
    expect(rig.sockets[0]!.protocols).toEqual(["tikk-bridge.toss-ticket-01", "tikk-bearer.TOK-T"]);

    host.setBridges({ kis: BRIDGE, toss: tossBridge });
    expect(rig.engine.inputs.at(-1)!.input).toEqual({ type: "command", value: { type: "set_host_capabilities", kis: true, toss: true } });
  });
});

describe("워커 한투 키 적재와 자리 app", () => {
  test("다리가 켜지면 한투 키를 직결 키 목록에 포함하고 appOnly에서 뺀다", async () => {
    const store = {
      keys: async () => [
        { broker: "kiwoom" as const, label: "키움 1", appKey: "KW-KEY", appSecret: "KW-SEC" },
        { broker: "kis" as const, label: "한투 1", appKey: "KIS-KEY", appSecret: "KIS-SEC", accountNo: "50012356-01" },
      ],
      engineDisabledKeys: async () => [],
    };
    const webSet = await engineKeySet(store, false);
    expect(webSet.workerKeys.map((k) => k.key.broker)).toEqual(["kiwoom"]);
    expect(webSet.appOnlyAccounts).toHaveLength(1);

    const appSet = await engineKeySet(store, true);
    expect(appSet.workerKeys.map((k) => k.key.broker)).toEqual(["kiwoom", "kis"]);
    expect(appSet.appOnlyAccounts).toEqual([]);
  });

  test("EngineService는 shell_bridge를 받으면 한투 키를 엔진에 올리고 주문 의도·장부 동기화를 origin=app으로 보낸다", async () => {
    const clock = new FakeClock();
    const commands: EngineCommandWire[] = [];
    const bridges: Array<KisBridgeConfig | null> = [];
    const intentOrigins: string[] = [];
    const appMessages: unknown[] = [];

    const engine: RunningEngine = {
      command: (command) => commands.push(command),
      setBridges: ({ kis }) => bridges.push(kis),
      dispose: () => undefined,
    };
    const store: WorkerStore = {
      keys: async () => [{ broker: "kis", label: "한투 1", appKey: "KIS-KEY", appSecret: "KIS-SEC", accountNo: "50012356-01" }],
      engineDisabledKeys: async () => [],
      setEngineKeyDisabled: async () => undefined,
      dropOrderJournal: async () => undefined,
      dropOrderSwitch: async () => undefined,
      dropAccumulateState: async () => undefined,
    };

    const service = new EngineService({
      now: () => clock.nowMs,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      ownEngine: async () => true,
      openStore: async () => store,
      createAudit: () => ({
        intent: async (request) => {
          intentOrigins.push(request.origin);
          return { kind: "recorded", ledger: { version: 2, open: [], claimed: [] } };
        },
        sendStarted: async () => "marked",
        result: async () => ({ kind: "recorded", result: { result: "accepted", orderNo: "1" }, ledger: { version: 3, open: [], claimed: ["1"] } }),
        ledger: async () => ({ version: 1, open: [], claimed: [], results: [] }),
        diagnostic: async () => true,
      }),
      startEngine: async (_bytes, _endpoints, _onEvent, _onMarket, hooks) => {
        bridges.push(hooks.bridges.kis);
        return engine;
      },
    });

    const control: ControlPort = { postMessage: vi.fn() };
    const appPort: AppPort = { postMessage: (msg) => appMessages.push(msg) };

    await service.receiveControl(
      control,
      {
        type: "attach_app",
        account: parseVaultAccountId("acct-A")!,
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        auditOrigin: "https://retrading.io",
        place: "app",
        kisBridge: BRIDGE,
      },
      appPort,
    );
    await service.receiveControl(control, { type: "module", bytes: new ArrayBuffer(4) });
    await settle();

    expect(bridges).toEqual([BRIDGE]);
    expect(commands.some((cmd) => cmd.type === "add_key" && cmd.key.broker === "kis")).toBe(true);

    const signedOrder = {
      deviceKey: "A".repeat(43),
      signedAtMs: 1000,
      signature: "S".repeat(86),
      idempotencyKey: "order-key-0000000001",
      command: {
        type: "place" as const,
        target: { broker: "kis" as const, brokerAccount: "50012356-01" },
        symbol: "005930",
        side: "buy" as const,
        venue: "krx" as const,
        price: { kind: "limit" as const, price: 70_000 },
        quantity: 1,
      },
    };
    await service.receiveApp(appPort, { type: "order", id: 9, order: signedOrder });
    await settle();
    expect(intentOrigins).toEqual(["app"]);

    const sync = engineSyncOf(
      {
        version: 4,
        open: [
          { origin: "web", idempotencyKey: "web-1", command: signedOrder.command, atMs: 1, sendStarted: true, unknownReported: false },
          { origin: "app", idempotencyKey: "app-1", command: signedOrder.command, atMs: 2, sendStarted: true, unknownReported: false },
        ],
        claimed: [],
      },
      () => false,
      "app",
    );
    expect(sync.orders.map((row) => row.key)).toEqual(["app-1"]);
  });
});
