import { ACK_OK, NXT_UNORDERABLE, SyntheticKiwoom, type ApiAnswer } from "./fixtures/kiwoom-direct/synthetic";
import { OrderAuditDesk } from "./fixtures/direct-app";
import { BROKER_BROWSER_ARGS, ENGINE_VERSION, mountVault, openVaultWithTwoKeys, placeCommand, portTyped, post, postPort, signedOrder, signedSwitch, startTradingEngine, typed } from "./fixtures/vault-engine";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { cell, expect, fixedWait, test as base } from "./harness";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const NEUTRAL_1904 = "이 종목은 선택한 시장에서 주문할 수 없습니다";
const KEY_A = "e2e-order-key-0000001";
const KEY_B = "e2e-order-key-0000002";
const KEY_C = "e2e-order-key-0000003";

const test = base.extend<{ kiwoom: SyntheticKiwoom; audits: OrderAuditDesk; gateway: SyntheticGateway }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await use(kiwoom);
    await kiwoom.stop();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  gateway: async ({ context, scenario, kiwoom, audits }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: kiwoom.connectSources, auditUrl: audits.url };
    await use(gateway);
  },
});

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const orderResults = async (page: import("@playwright/test").Page) =>
  (await typed(page, "order_result")) as unknown as {
    id: number;
    key: string;
    outcome: { status: string; reply?: { orderNo: string; duplicate: boolean }; error?: { code: string; manualActionRequired: boolean } };
    text?: string;
  }[];

const placed = (kiwoom: SyntheticKiwoom) => kiwoom.apiRequests.filter((request) => request.apiId === "kt10000");

test("스위치가 꺼져 있으면 의도도 주문도 나가지 않고, 켜면 의도를 먼저 남긴 뒤 주문하며 같은 키는 한 번만 보낸다", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);

  await postPort(page, { type: "order", id: 10, order: signedOrder(KEY_A) });
  await expect.poll(async () => (await orderResults(page)).map((reply) => [reply.id, reply.outcome.error?.code])).toEqual([[10, "order_switch_off"]]);
  expect(audits.of("intent")).toHaveLength(0);
  expect(placed(kiwoom)).toHaveLength(0);

  await postPort(page, { type: "order_switch", id: 11, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 11)).toBe(true);
  expect(audits.of("switch")).toHaveLength(1);
  expect(audits.of("switch")[0]?.origin).toBe(VAULT_ORIGIN);

  await postPort(page, { type: "order", id: 12, order: signedOrder(KEY_A) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 12).map((reply) => reply.outcome.reply?.orderNo)).toEqual(["0000999"]);
  expect(audits.of("intent")).toHaveLength(1);
  expect(placed(kiwoom)).toHaveLength(1);
  expect(placed(kiwoom)[0]).toMatchObject({ path: "/api/dostk/ordr", appKey: "SYNTH-APPKEY-engine-one", body: { dmst_stex_tp: "KRX", stk_cd: "005930", ord_qty: "3", ord_uv: "70000", trde_tp: "0" } });
  await expect.poll(() => audits.of("result").length).toBe(1);
  expect(audits.of("result")[0]?.body).toMatchObject({ idempotencyKey: KEY_A, result: { result: "accepted", orderNo: "0000999" } });

  await postPort(page, { type: "order", id: 13, order: signedOrder(KEY_A) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 13).map((reply) => [reply.outcome.reply?.orderNo, reply.outcome.reply?.duplicate])).toEqual([["0000999", true]]);
  expect(placed(kiwoom)).toHaveLength(1);
  expect(audits.of("intent")).toHaveLength(2);

  await postPort(page, { type: "order_switch", id: 14, signed: signedSwitch(false) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 14)).toBe(true);
  await postPort(page, { type: "order", id: 15, order: signedOrder(KEY_B) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 15).map((reply) => reply.outcome.error?.code)).toEqual(["order_switch_off"]);
  expect(placed(kiwoom)).toHaveLength(1);
});

test("서버가 의도를 받지 않으면 증권사로 주문이 나가지 않고 그 사유를 앱에 돌려준다", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);
  await postPort(page, { type: "order_switch", id: 20, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 20)).toBe(true);

  audits.overrides.intent = { status: 409, body: { code: "unknown_pending", message: "결과를 모르는 주문이 있습니다" } };
  await postPort(page, { type: "order", id: 21, order: signedOrder(KEY_A) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 21).map((reply) => reply.outcome.error?.code)).toEqual(["unknown_pending"]);

  audits.overrides.intent = { status: 401, body: { code: "stale_signature", message: "서명이 오래됐습니다" } };
  await postPort(page, { type: "order", id: 22, order: signedOrder(KEY_B) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 22).map((reply) => reply.outcome.error?.code)).toEqual(["stale_signature"]);
  await fixedWait(page, 300, "거절된 뒤 증권사 주문 호출이 생기지 않음을 보려면 일정 시간 지켜봐야 한다");
  expect(placed(kiwoom)).toHaveLength(0);
});

test("1904 거절은 원문 대신 중립 문구가 결과와 함께 앱에 가고, 앱 응답에 증권사 문구가 없다", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);
  await postPort(page, { type: "order_switch", id: 30, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 30)).toBe(true);

  kiwoom.apiAnswer = (request) => (request.apiId === "kt10000" ? { body: NXT_UNORDERABLE } : undefined);
  await postPort(page, { type: "order", id: 31, order: signedOrder(KEY_A, placeCommand({ venue: "nxt" })) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 31).map((reply) => reply.text)).toEqual([NEUTRAL_1904]);
  const result = (await orderResults(page)).find((reply) => reply.id === 31)!;
  expect(result.outcome.status).toBe("err");
  await expect.poll(() => audits.of("result").length).toBe(1);

  const everything = JSON.stringify([await typed(page, "order_result"), await typed(page, "order_event"), await typed(page, "event"), await typed(page, "failed")]);
  expect(everything).not.toContain("NXT");
  expect(everything).not.toContain("1904");
});

test("응답 없이 끊긴 주문은 서버 행을 열린 채 두고 장부와 보기를 탭에 넘기며, 워커는 사용자 확정을 받지 않는다 (F63)", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);
  await postPort(page, { type: "order_switch", id: 40, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 40)).toBe(true);

  kiwoom.apiAnswer = (request) => (request.apiId === "kt10000" ? "reset" : undefined);
  await postPort(page, { type: "order", id: 41, order: signedOrder(KEY_C) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 41).map((reply) => [reply.outcome.error?.code, reply.outcome.error?.manualActionRequired])).toEqual([["unknown", true]]);
  await expect.poll(() => audits.of("result").map((seen) => (seen.body as { result: { result: string } }).result.result)).toContain("unknown");
  expect(audits.rows.get(KEY_C)?.result).toBeNull();
  const deskEvents = async () => (await typed(page, "order_event")).map((reply) => reply.event as { type: string; key?: string; view?: string; ledger?: { open: { idempotencyKey: string }[] } });
  await expect.poll(async () => (await deskEvents()).some((event) => event.type === "order_view" && event.key === KEY_C)).toBe(true);
  expect((await deskEvents()).some((event) => event.type === "order_ledger" && event.ledger?.open.some((row) => row.idempotencyKey === KEY_C))).toBe(true);
  expect((await deskEvents()).map((event) => event.type)).not.toContain("order_result");

  const resultsBefore = audits.of("result").length;
  await postPort(page, { type: "order_resolve", id: 42, resolution: { deviceKey: "D".repeat(43), idempotencyKey: KEY_C, orderNo: "0000555", signedAtMs: Date.now(), signature: "S".repeat(86) } });
  await expect.poll(async () => (await typed(page, "failed")).some((reply) => reply.id === 42)).toBe(true);
  expect(audits.of("result").filter((seen) => (seen.body as { result: { by?: string } }).result.by === "user")).toHaveLength(0);
  expect(audits.of("result").length).toBeGreaterThanOrEqual(resultsBefore);
});

test("키에 계좌번호가 없으면 엔진이 증권사에서 읽어 앱에 알리고, 그 계좌가 아닌 주문은 보내지 않는다", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  void audits;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);
  const named = (await typed(page, "event")).map((reply) => reply.event as { type: string; account?: string }).filter((event) => event.type === "key_account");
  expect(named.map((event) => event.account)).toEqual(["5000000100"]);
  expect(kiwoom.apiRequests.filter((request) => request.apiId === "ka00001").map((request) => request.appKey)).toContain("SYNTH-APPKEY-engine-one");

  await postPort(page, { type: "order_switch", id: 50, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 50)).toBe(true);
  await postPort(page, { type: "order", id: 51, order: signedOrder(KEY_A, placeCommand({ target: { broker: "kiwoom", brokerAccount: "5999999999" } })) });
  await expect.poll(async () => (await orderResults(page)).filter((reply) => reply.id === 51).length).toBe(1);
  expect(placed(kiwoom)).toHaveLength(0);
});

test("계좌 조회는 그 계좌의 키로 보내고 결과를 물은 id로 돌려주며, 모르는 계좌는 보내지 않는다", async ({ page, kiwoom, audits, gateway }) => {
  void gateway;
  void audits;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);

  await postPort(page, { type: "query", id: 60, target: { broker: "kiwoom", brokerAccount: "5000000100" }, query: { type: "balance" } });
  await postPort(page, { type: "query", id: 61, target: { broker: "kiwoom", brokerAccount: "5000000100" }, query: { type: "holdings" } });
  await postPort(page, { type: "query", id: 62, target: { broker: "kiwoom", brokerAccount: "5000000100" }, query: { type: "buying_power", symbol: "005930", price: 70000 } });
  await postPort(page, { type: "query", id: 63, target: { broker: "kiwoom", brokerAccount: "5999999999" }, query: { type: "balance" } });
  type Answer = { id: number; outcome: { status: string; reply?: { type: string; balance?: { evaluationWon: number }; items?: { symbol: string }[]; power?: { cashWon: number } }; error?: { code: string } } };
  await expect.poll(async () => (await typed(page, "query_result")).length).toBe(4);
  const answers = new Map(((await typed(page, "query_result")) as unknown as Answer[]).map((answer) => [answer.id, answer.outcome]));
  expect(answers.get(60)?.reply?.balance?.evaluationWon).toBe(1_200_000);
  expect(answers.get(61)?.reply?.items?.map((item) => item.symbol)).toEqual(["005930"]);
  expect(answers.get(62)?.reply?.power?.cashWon).toBe(213_000);
  expect(answers.get(63)?.error?.code).toBe("unknown_broker_account");
  const asked = kiwoom.apiRequests.filter((request) => ["kt00018", "kt00011"].includes(request.apiId));
  expect(asked.map((request) => [request.apiId, request.appKey])).toEqual([
    ["kt00018", "SYNTH-APPKEY-engine-one"],
    ["kt00018", "SYNTH-APPKEY-engine-one"],
    ["kt00011", "SYNTH-APPKEY-engine-one"],
  ]);
  expect(asked[2]!.body).toMatchObject({ stk_cd: "005930", uv: "70000" });
});

test("탭 A에서 주문한 뒤 탭 A를 닫아도 워커가 결과를 감사에 보고하고 탭 B는 닫힌 장부 스냅샷을 받는다", async ({ page, context, kiwoom, audits, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startTradingEngine(page, kiwoom);
  await postPort(page, { type: "order_switch", id: 70, signed: signedSwitch(true) });
  await expect.poll(async () => (await typed(page, "done")).some((reply) => reply.id === 70)).toBe(true);

  const tabB = await context.newPage();
  await tabB.setViewportSize({ width: 1440, height: 900 });
  await tabB.goto("/");
  await expect(cell(tabB)).toHaveAttribute("aria-busy", "false");
  await mountVault(tabB);
  await post(tabB, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await expect.poll(async () => (await portTyped(tabB, "ready")).length).toBe(1);

  let releaseOrder!: (answer: ApiAnswer) => void;
  kiwoom.apiAnswer = (request) => {
    if (request.apiId !== "kt10000") return undefined;
    return new Promise<ApiAnswer>((resolve) => {
      releaseOrder = resolve;
    });
  };

  await postPort(page, { type: "order", id: 71, order: signedOrder(KEY_A) });
  await expect.poll(() => placed(kiwoom).length).toBe(1);
  await page.close();

  releaseOrder({ body: ACK_OK("0000888") });
  await expect.poll(() => audits.of("result").length).toBe(1);
  expect(audits.of("result")[0]?.body).toMatchObject({ idempotencyKey: KEY_A, result: { result: "accepted", orderNo: "0000888" } });
  const ledgers = async () =>
    (await typed(tabB, "order_event")).map((reply) => reply.event as { type: string; ledger?: { version: number; open: { idempotencyKey: string }[] } }).flatMap((event) => (event.type === "order_ledger" && event.ledger ? [event.ledger] : []));
  await expect.poll(async () => (await ledgers()).some((ledger) => ledger.open.some((row) => row.idempotencyKey === KEY_A))).toBe(true);
  await expect.poll(async () => (await ledgers()).at(-1)).toEqual({ version: audits.version, open: [], claimed: ["0000888"] });
  await tabB.close();
});
