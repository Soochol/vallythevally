import { bookFrame, IP_REJECTED, SyntheticKiwoom, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { ENGINE_VERSION, everything, fingerprintOf, frameReplies, KEY_ONE, KEY_TWO, openVaultWithTwoKeys, ownerOf, post, postPort, replies, startEngine, typed, wanted } from "./fixtures/vault-engine";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { decodeMarketBatch } from "../src/vault/engine/marketWire";
import { expect, fixedWait, test as base } from "./harness";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;

const test = base.extend<{ kiwoom: SyntheticKiwoom; gateway: SyntheticGateway }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await use(kiwoom);
    await kiwoom.stop();
  },
  gateway: async ({ context, scenario, kiwoom }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: kiwoom.connectSources };
    await use(gateway);
  },
});

type MarketItem = { type: string; symbol: string; state?: { asks: { price: number }[] }; prints?: { price: number; strengthCenti?: number; sameTimeRatioCenti?: number }[] };

const marketItems = async (page: Parameters<typeof typed>[0]): Promise<MarketItem[]> =>
  (await typed(page, "market_bin")).flatMap((reply) => (decodeMarketBatch(Uint8Array.from(reply.bytes as number[]).buffer) ?? []) as unknown as MarketItem[]);

test("두 키로 토큰을 두 번 받고 소켓 둘을 열어, 내 종목을 등록하고 체결·호가를 앱 포트로 돌려준다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);

  expect(kiwoom.tokenRequests.map((request) => request.appKey).sort()).toEqual([KEY_ONE.appKey, KEY_TWO.appKey].sort());
  for (const request of kiwoom.tokenRequests) expect(request).toMatchObject({ origin: VAULT_ORIGIN, apiId: "au10001", authorization: undefined });
  const listing = (await typed(page, "keys")).at(-1) as unknown as { keys: { id: string; broker: string; alias: string; disabled: boolean }[] };
  expect(listing.keys).toEqual([
    { id: await fingerprintOf(KEY_ONE.appKey), broker: "kiwoom", alias: KEY_ONE.label, disabled: false },
    { id: await fingerprintOf(KEY_TWO.appKey), broker: "kiwoom", alias: KEY_TWO.label, disabled: false },
  ]);

  const symbols = ["005930", "000660", "035420"];
  await postPort(page, { type: "command", id: 2, command: { type: "want_symbols", symbols, windows: symbols.length } });
  await expect.poll(() => everything(kiwoom).sort()).toEqual(wanted(symbols));
  const owner = kiwoom.liveSockets().find((socket) => kiwoom.registered(socket).includes("0B:005930_AL"))!;

  owner.send(tradeFrame("999999", 1_000));
  owner.send(tradeFrame("005930", 71_200, { "228": "112.34", "851": "9395" }));
  owner.send(bookFrame("005930", 70_000));
  owner.send(bookFrame("005930", 71_000));
  await expect
    .poll(async () => (await marketItems(page)).filter((item) => item.type === "book").at(-1)?.state?.asks[0]?.price)
    .toBe(71_100);
  const market = await marketItems(page);
  expect(market.filter((item) => item.type === "trades").map((item) => [item.symbol, item.prints![0]!.price, item.prints![0]!.strengthCenti, item.prints![0]!.sameTimeRatioCenti])).toEqual([["005930", 71_200, 11_234, 9_395]]);
  expect(market.map((item) => item.symbol)).not.toContain("999999");

  const events = (await typed(page, "event")).map((reply) => (reply.event as { type: string }).type);
  expect(events).toEqual(expect.arrayContaining(["key", "seats"]));
  const relayedThroughFrame = (await frameReplies(page)).map((reply) => reply.type);
  expect(relayedThroughFrame).toContain("engine_port");
  for (const engineType of ["keys", "market", "market_bin", "event", "order_result", "query_result"]) expect(relayedThroughFrame).not.toContain(engineType);
  const everythingSent = JSON.stringify(await replies(page));
  for (const secret of [KEY_ONE.appKey, KEY_ONE.appSecret, KEY_TWO.appKey, KEY_TWO.appSecret, "SYNTH-TOKEN"]) expect(everythingSent).not.toContain(secret);
});

test("이 키 쓰지 않기는 그 키의 소켓을 닫고 종목을 다른 키로 옮기며, 다시 켜면 토큰을 새로 받는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);
  const symbols = ["005930", "000660", "035420"];
  await postPort(page, { type: "command", id: 2, command: { type: "want_symbols", symbols, windows: symbols.length } });
  await expect.poll(() => everything(kiwoom).sort()).toEqual(wanted(symbols));

  const first = ownerOf(kiwoom, KEY_ONE.appKey);
  const second = ownerOf(kiwoom, KEY_TWO.appKey);
  const id = await fingerprintOf(KEY_ONE.appKey);
  await postPort(page, { type: "command", id: 3, command: { type: "set_key_disabled", id, disabled: true } });
  await expect.poll(() => first.closed).toBe(true);
  await expect.poll(() => kiwoom.registered(second).sort()).toEqual(wanted(symbols));
  expect(kiwoom.tokenRequests).toHaveLength(2);
  await expect
    .poll(async () => (await typed(page, "event")).some((reply) => JSON.stringify(reply.event) === JSON.stringify({ type: "key", key: id, view: { type: "disabled" } })))
    .toBe(true);

  await postPort(page, { type: "command", id: 4, command: { type: "set_key_disabled", id, disabled: false } });
  await expect.poll(() => kiwoom.tokenRequests.filter((request) => request.appKey === KEY_ONE.appKey).length).toBe(2);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(2);
  await expect.poll(() => everything(kiwoom).sort()).toEqual(wanted(symbols));
});

test("8050이면 이 PC의 직결을 모두 멈추고 IP 등록 필요를 알리며, 다시 연결을 눌러야 한 번 다시 시도한다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  kiwoom.tokenBody = () => IP_REJECTED;
  await openVaultWithTwoKeys(page);
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await expect
    .poll(async () => (await typed(page, "event")).some((reply) => (reply.event as { type: string; pool?: { type: string } }).pool?.type === "ip_registration_needed"))
    .toBe(true);
  expect(kiwoom.sockets).toHaveLength(0);
  const attempts = kiwoom.tokenRequests.length;
  expect(attempts).toBeGreaterThanOrEqual(1);
  await fixedWait(page, 500, "멈춘 뒤 새 토큰 요청이 없음을 보려면 일정 시간 지켜봐야 한다");
  expect(kiwoom.tokenRequests).toHaveLength(attempts);

  kiwoom.tokenBody = (appKey, attempt) => `{"expires_dt":"20991231235959","token_type":"bearer","token":"SYNTH-TOKEN-${appKey}-${attempt}","return_code":0,"return_msg":""}`;
  await postPort(page, { type: "command", id: 2, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length).toBe(2);
});

test("버전이 다르면 engine_unavailable(version)만 답하고 토큰도 소켓도 만들지 않는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION + 1 });
  await expect.poll(async () => (await typed(page, "engine_unavailable")).map((reply) => reply.reason)).toEqual(["version"]);
  await fixedWait(page, 300, "불가 답 뒤에 토큰·소켓이 생기지 않음을 보려면 일정 시간 지켜봐야 한다");
  expect(await typed(page, "engine_port")).toHaveLength(0);
  expect(kiwoom.tokenRequests).toHaveLength(0);
  expect(kiwoom.sockets).toHaveLength(0);
});

test("앱이 보낼 수 있는 명령은 허용 목록뿐이고, 금고 창은 엔진 명령을 중계하지 않는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await post(page, { type: "engine_command", id: 10, command: { type: "want_symbols", symbols: ["005930"] } });
  await expect.poll(async () => (await typed(page, "failed")).map((reply) => [reply.id, reply.code])).toEqual([[10, "unknown_command"]]);
  await startEngine(page, kiwoom);
  const key = { broker: "kiwoom", label: "x", appKey: "SYNTH-APPKEY-injected", appSecret: "SYNTH-SECRET-injected" };
  await postPort(page, { type: "command", id: 11, command: { type: "add_key", id: await fingerprintOf(key.appKey), key } });
  await postPort(page, { type: "command", id: 12, command: { type: "place_order", key: "x", command: {} } });
  await postPort(page, { type: "command", id: 13, command: { type: "remove_key", id: await fingerprintOf(KEY_ONE.appKey) } });
  await expect.poll(async () => (await typed(page, "failed")).map((reply) => [reply.id, reply.code])).toEqual([[10, "unknown_command"], [11, "unknown_command"], [12, "unknown_command"], [13, "unknown_command"]]);
  expect(kiwoom.tokenRequests.map((request) => request.appKey)).not.toContain(key.appKey);
  expect(kiwoom.liveSockets()).toHaveLength(2);
});

test("금고를 잠그면 열린 소켓을 모두 닫고 키를 엔진에서 뺀다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);
  await post(page, { type: "lock", id: 20 });
  await expect.poll(async () => (await typed(page, "result")).some((reply) => reply.id === 20)).toBe(true);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
  await fixedWait(page, 300, "잠근 뒤 새 소켓·토큰 요청이 없음을 보려면 일정 시간 지켜봐야 한다");
  expect(kiwoom.sockets).toHaveLength(2);
  expect(kiwoom.tokenRequests).toHaveLength(2);
});

test("금고 저장소에는 토큰이나 시세 연결 정보가 평문으로 남지 않는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);
  const vaultFrame = page.frames().find((frame) => frame.url().startsWith(VAULT_ORIGIN))!;
  const stored = await vaultFrame.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const opening = indexedDB.open("tikk-vault");
        opening.onsuccess = () => {
          const request = opening.result.transaction("vault", "readonly").objectStore("vault").getAllKeys();
          request.onsuccess = () => resolve(request.result.map(String));
        };
      }),
  );
  expect(stored.sort()).toEqual(["keys", "wrap"]);
});

test("직결 모드 금고는 connect·lease를 unknown_command로 거절하고 CSP에 게이트웨이 출처가 없으며 게이트웨이 요청이 0건이다", async ({ page, kiwoom, gateway }) => {
  void kiwoom;
  gateway.direct = true;
  let vaultCsp = "";
  page.on("response", (response) => {
    if (response.url() === `${VAULT_ORIGIN}/vault.html`) vaultCsp = response.headers()["content-security-policy"] ?? "";
  });
  await openVaultWithTwoKeys(page);
  expect(vaultCsp).toContain("connect-src");
  expect(vaultCsp).not.toContain("https://gw.tikk.test");

  await post(page, { type: "connect", id: 30, ticket: "fake-ticket" });
  await post(page, { type: "lease", id: 31, ticket: "fake-ticket", expiresAt: Math.floor(Date.now() / 1000) + 60, orderAllowed: false });
  await expect.poll(async () => (await typed(page, "failed")).map((reply) => [reply.id, reply.code])).toEqual([
    [30, "unknown_command"],
    [31, "unknown_command"],
  ]);
  expect(gateway.gatewayRequests).toEqual([]);
});
