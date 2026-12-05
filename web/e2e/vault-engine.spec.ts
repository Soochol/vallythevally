import type { FrameLocator, Page } from "@playwright/test";
import { toBase64url } from "../src/vault/bytes";
import { keyFingerprint } from "../src/vault/store";
import { bookFrame, IP_REJECTED, SyntheticKiwoom, type SyntheticSocket, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { cell, expect, fixedWait, test as base } from "./harness";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const ENGINE_VERSION = 1;
const KEY_ONE = { label: "주계좌", appKey: "SYNTH-APPKEY-engine-one", appSecret: "SYNTH-SECRET-engine-one" };
const KEY_TWO = { label: "보조계좌", appKey: "SYNTH-APPKEY-engine-two", appSecret: "SYNTH-SECRET-engine-two" };
const MARKET_TYPES = ["0B", "0D", "0w", "0F"];

type Reply = { type: string; [field: string]: unknown };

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

test.use({ launchOptions: { chromiumSandbox: true, args: ["--ignore-certificate-errors", "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksForWorkers,PrivateNetworkAccessForWorkers,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults"] } });

const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="엔진 시험 금고"]');

const fingerprintOf = async (appKey: string) => toBase64url(await keyFingerprint({ broker: "kiwoom", appKey }));

async function mountVault(page: Page): Promise<void> {
  await page.evaluate(
    async ({ origin }) => {
      const store: unknown[] = [];
      (window as unknown as { vaultReplies: unknown[] }).vaultReplies = store;
      window.addEventListener("message", (event) => {
        if (event.origin === origin) store.push(event.data);
      });
      const iframe = document.createElement("iframe");
      iframe.title = "엔진 시험 금고";      iframe.src = `${origin}/vault.html`;
      document.body.append(iframe);
    },
    { origin: VAULT_ORIGIN },
  );
  await expect.poll(() => replies(page).then((all) => all.some((reply) => reply.type === "ready"))).toBe(true);
}

const replies = (page: Page): Promise<Reply[]> => page.evaluate(() => (window as unknown as { vaultReplies: Reply[] }).vaultReplies.slice());

const typed = async (page: Page, type: string) => (await replies(page)).filter((reply) => reply.type === type);

async function post(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate(({ origin, message: body }) => document.querySelector("iframe")!.contentWindow!.postMessage(body, origin), { origin: VAULT_ORIGIN, message });
}

async function saveVaultKey(page: Page, key: { label: string; appKey: string; appSecret: string }): Promise<void> {
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill(key.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(key.appKey);
  await frame.getByLabel("시크릿").fill(key.appSecret);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`키움 · ${key.label}`)).toBeVisible();
}

async function openVaultWithTwoKeys(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await mountVault(page);
  await saveVaultKey(page, KEY_ONE);
  await saveVaultKey(page, KEY_TWO);
}

async function startEngine(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await expect.poll(async () => (await typed(page, "engine_ready")).length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length).toBe(2);
}

const ownerOf = (kiwoom: SyntheticKiwoom, appKey: string): SyntheticSocket => kiwoom.sockets.find((socket) => JSON.stringify(socket.trnm("LOGIN")).includes(appKey))!;

const everything = (kiwoom: SyntheticKiwoom): string[] => kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));

const wanted = (symbols: string[]) => symbols.flatMap((symbol) => MARKET_TYPES.map((type) => `${type}:${symbol}_AL`)).sort();

test("두 키로 토큰을 두 번 받고 소켓 둘을 열어, 내 종목을 등록하고 체결·호가를 앱 포트로 돌려준다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);

  expect(kiwoom.tokenRequests.map((request) => request.appKey).sort()).toEqual([KEY_ONE.appKey, KEY_TWO.appKey].sort());
  for (const request of kiwoom.tokenRequests) expect(request).toMatchObject({ origin: VAULT_ORIGIN, apiId: "au10001", authorization: undefined });
  const listing = (await typed(page, "engine_keys")).at(-1) as unknown as { keys: { id: string; broker: string; alias: string }[] };
  expect(listing.keys).toEqual([
    { id: await fingerprintOf(KEY_ONE.appKey), broker: "kiwoom", alias: KEY_ONE.label },
    { id: await fingerprintOf(KEY_TWO.appKey), broker: "kiwoom", alias: KEY_TWO.label },
  ]);

  const symbols = ["005930", "000660", "035420"];
  await post(page, { type: "engine_command", id: 2, command: { type: "want_symbols", symbols } });
  await expect.poll(() => everything(kiwoom).sort()).toEqual(wanted(symbols));
  const owner = kiwoom.liveSockets().find((socket) => kiwoom.registered(socket).includes("0B:005930_AL"))!;

  owner.send(tradeFrame("999999", 1_000));
  owner.send(tradeFrame("005930", 71_200));
  owner.send(bookFrame("005930", 70_000));
  owner.send(bookFrame("005930", 71_000));
  await expect
    .poll(async () => (await typed(page, "engine_market")).flatMap((reply) => reply.data as { type: string; symbol: string; state?: { asks: { price: number }[] } }[]).filter((item) => item.type === "book").at(-1)?.state?.asks[0]?.price)
    .toBe(71_100);
  const market = (await typed(page, "engine_market")).flatMap((reply) => reply.data as { type: string; symbol: string; prints?: { price: number }[] }[]);
  expect(market.filter((item) => item.type === "trades").map((item) => [item.symbol, item.prints![0]!.price])).toEqual([["005930", 71_200]]);
  expect(market.map((item) => item.symbol)).not.toContain("999999");

  const events = (await typed(page, "engine_event")).map((reply) => (reply.event as { type: string }).type);
  expect(events).toEqual(expect.arrayContaining(["key", "seats"]));
  const everythingSent = JSON.stringify(await replies(page));
  for (const secret of [KEY_ONE.appKey, KEY_ONE.appSecret, KEY_TWO.appKey, KEY_TWO.appSecret, "SYNTH-TOKEN"]) expect(everythingSent).not.toContain(secret);
});

test("이 키 쓰지 않기는 그 키의 소켓을 닫고 종목을 다른 키로 옮기며, 다시 켜면 토큰을 새로 받는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await startEngine(page, kiwoom);
  const symbols = ["005930", "000660", "035420"];
  await post(page, { type: "engine_command", id: 2, command: { type: "want_symbols", symbols } });
  await expect.poll(() => everything(kiwoom).sort()).toEqual(wanted(symbols));

  const first = ownerOf(kiwoom, KEY_ONE.appKey);
  const second = ownerOf(kiwoom, KEY_TWO.appKey);
  const id = await fingerprintOf(KEY_ONE.appKey);
  await post(page, { type: "engine_command", id: 3, command: { type: "set_key_disabled", id, disabled: true } });
  await expect.poll(() => first.closed).toBe(true);
  await expect.poll(() => kiwoom.registered(second).sort()).toEqual(wanted(symbols));
  expect(kiwoom.tokenRequests).toHaveLength(2);
  await expect
    .poll(async () => (await typed(page, "engine_event")).some((reply) => JSON.stringify(reply.event) === JSON.stringify({ type: "key", key: id, view: { type: "disabled" } })))
    .toBe(true);

  await post(page, { type: "engine_command", id: 4, command: { type: "set_key_disabled", id, disabled: false } });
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
    .poll(async () => (await typed(page, "engine_event")).some((reply) => (reply.event as { type: string; pool?: { type: string } }).pool?.type === "ip_registration_needed"))
    .toBe(true);
  expect(kiwoom.sockets).toHaveLength(0);
  const attempts = kiwoom.tokenRequests.length;
  expect(attempts).toBeGreaterThanOrEqual(1);
  await fixedWait(page, 500, "멈춘 뒤 새 토큰 요청이 없음을 보려면 일정 시간 지켜봐야 한다");
  expect(kiwoom.tokenRequests).toHaveLength(attempts);

  kiwoom.tokenBody = (appKey, attempt) => `{"expires_dt":"20991231235959","token_type":"bearer","token":"SYNTH-TOKEN-${appKey}-${attempt}","return_code":0,"return_msg":""}`;
  await post(page, { type: "engine_command", id: 2, command: { type: "reconnect" } });
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length).toBe(2);
});

test("버전이 다르면 engine_unavailable(version)만 답하고 토큰도 소켓도 만들지 않는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION + 1 });
  await expect.poll(async () => (await typed(page, "engine_unavailable")).map((reply) => reply.reason)).toEqual(["version"]);
  await fixedWait(page, 300, "불가 답 뒤에 토큰·소켓이 생기지 않음을 보려면 일정 시간 지켜봐야 한다");
  expect(await typed(page, "engine_ready")).toHaveLength(0);
  expect(kiwoom.tokenRequests).toHaveLength(0);
  expect(kiwoom.sockets).toHaveLength(0);
});

test("앱이 보낼 수 있는 명령은 허용 목록뿐이고, 인사 전의 명령은 받지 않는다", async ({ page, kiwoom, gateway }) => {
  void gateway;
  await openVaultWithTwoKeys(page);
  await post(page, { type: "engine_command", id: 10, command: { type: "want_symbols", symbols: ["005930"] } });
  await expect.poll(async () => (await typed(page, "failed")).map((reply) => [reply.id, reply.code])).toEqual([[10, "unsupported"]]);
  await startEngine(page, kiwoom);
  const key = { broker: "kiwoom", label: "x", appKey: "SYNTH-APPKEY-injected", appSecret: "SYNTH-SECRET-injected" };
  await post(page, { type: "engine_command", id: 11, command: { type: "add_key", id: await fingerprintOf(key.appKey), key } });
  await post(page, { type: "engine_command", id: 12, command: { type: "place_order", key: "x", command: {} } });
  await post(page, { type: "engine_command", id: 13, command: { type: "remove_key", id: await fingerprintOf(KEY_ONE.appKey) } });
  await expect.poll(async () => (await typed(page, "failed")).map((reply) => [reply.id, reply.code])).toEqual([[10, "unsupported"], [11, "unknown_command"], [12, "unknown_command"], [13, "unknown_command"]]);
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
  expect(stored.sort()).toEqual(["keys", "return", "wrap"]);
});
