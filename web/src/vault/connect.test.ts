import { describe, expect, test } from "vitest";
import fixture from "./hpke.fixture.json";
import { buffer, fromBase64url, toBase64url, utf8 } from "./bytes";
import { certificateSigningInput } from "./certificate";
import { connectKeys, type GatewayVaultConfig, type Keyring, mapGatewayRejection, parseConfig, sealLease } from "./connect";
import { decodeEnvelope, envelopeAad, encodeEnvelope, envelopeFromBase64url, HPKE_INFO, LEASE_MAX_LIFETIME_SECS, ticketParty } from "./envelope";
import { open, seal } from "./hpke";
import { DIRECT_VAULT_COMMANDS, parseCommand, VAULT_COMMANDS } from "./protocol";
import { keyFingerprint, type StoredKey, type StoredToken } from "./store";

const NOW = 1_795_000_000;
const GW = "https://gw.example";
const KEY: StoredKey = { broker: "kiwoom", label: "주", appKey: "SYNTH-APPKEY-1", appSecret: "SYNTH-SECRET-1" };

async function setup(keys: StoredKey[] = [KEY], tokens: StoredToken[] = []) {
  const gateway = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const gatewayPublic = new Uint8Array(await crypto.subtle.exportKey("raw", gateway.publicKey));
  const root = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const rootPublic = new Uint8Array(await crypto.subtle.exportKey("raw", root.publicKey));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, root.privateKey, buffer(certificateSigningInput(9, gatewayPublic, NOW + 600))));
  const returnKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const saved: StoredToken[][] = [];
  const keyring: Keyring = { keys: async () => keys, tokens: async () => tokens, saveTokens: async (next) => void saved.push([...next]), returnKey, returnPublic: new Uint8Array(await crypto.subtle.exportKey("raw", returnKey.publicKey)) };
  const config: GatewayVaultConfig = { direct: false, appOrigin: "https://app.example", gatewayUrl: GW, rootPublicKey: toBase64url(rootPublic) };
  const seen: { bundle: { keys: StoredKey[]; tokens: StoredToken[]; tokenReturnKey: string }; body: Uint8Array; headers: Record<string, string> }[] = [];
  let status = 200;
  let sessionAccount: string | null = toBase64url(new Uint8Array(16).fill(1));
  let returnedTokens: unknown[] | null = null;
  const sessionCalls: RequestInit[] = [];
  const token = (key: StoredKey): Promise<StoredToken> => keyFingerprint(key).then((print) => ({ broker: key.broker, keyFingerprint: toBase64url(print), accessToken: "SYNTH-TOKEN-new", expiresAt: NOW + 3600, proof: "p" }));
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (url === "https://app.example/v1/session") {
      sessionCalls.push(init ?? {});
      return sessionAccount === null ? Response.json({ code: "unauthorized" }, { status: 401 }) : Response.json({ account: sessionAccount, provider: "google", createdAt: 1, deviceKeyBound: true });
    }
    if (url === `${GW}/v1/gateway-key` || url === `${GW}/v1/gateway-lease-key`) return Response.json({ recipient: 9, publicKey: toBase64url(gatewayPublic), notAfter: NOW + 600, signature: toBase64url(signature) });
    const body = new Uint8Array(init!.body as ArrayBuffer);
    const headers = init!.headers as Record<string, string>;
    const party = ticketParty(headers.Authorization!.slice("Bearer ".length));
    const envelope = decodeEnvelope(body);
    const plain = await open(gateway.privateKey, gatewayPublic, HPKE_INFO.keys_to_gateway, envelopeAad(envelope, party), envelope);
    const bundle = JSON.parse(new TextDecoder().decode(plain));
    seen.push({ bundle, body, headers });
    if (status !== 200) return Response.json({ code: "key_in_use" }, { status });
    const tokensHead = { purpose: "tokens_to_vault" as const, recipient: 0, expiresAt: NOW + 120, nonce: new Uint8Array(16).fill(3) };
    const returned = await seal(fromBase64url(bundle.tokenReturnKey), HPKE_INFO.tokens_to_vault, envelopeAad(tokensHead, party), utf8(JSON.stringify({ tokens: returnedTokens ?? [await token(bundle.keys[0])] })));
    return Response.json({ reply: { brokers: ["kiwoom"], orderSwitch: false, lease: "grace_period" }, sealedTokens: toBase64url(encodeEnvelope({ ...tokensHead, ...returned })) });
  }) as unknown as typeof fetch;
  return { gateway, gatewayPublic, config, keyring, fetcher, seen, saved, sessionCalls, setStatus: (next: number) => (status = next), setSession: (next: string | null) => (sessionAccount = next), setReturned: (next: unknown[]) => (returnedTokens = next), token };
}

describe("금고 연결", () => {
  test("키를 봉투로만 보내고, 돌아온 토큰을 금고에 둔다", async () => {
    const env = await setup();
    const outcome = await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW);
    expect(outcome).toEqual({ ok: true, brokers: ["kiwoom"] });
    const [call] = env.seen;
    expect(call!.headers).toEqual({ Authorization: `Bearer ${fixture.ticket}`, "Content-Type": "application/octet-stream" });
    expect(new TextDecoder("latin1").decode(call!.body)).not.toMatch(/SYNTH-/);
    expect(call!.bundle.keys).toEqual([KEY]);
    expect(call!.bundle.tokenReturnKey).toBe(toBase64url(env.keyring.returnPublic));
    expect(env.saved).toEqual([[await env.token(KEY)]]);
    expect(env.sessionCalls[0]!.credentials).toBe("include");
  });

  test("로그인한 계정과 입장권의 계정이 다르면 키를 보내지 않는다", async () => {
    const env = await setup();
    env.setSession(toBase64url(new Uint8Array(16).fill(2)));
    expect(await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW)).toEqual({ ok: false, code: "account_mismatch" });
    env.setSession(null);
    expect(await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW)).toEqual({ ok: false, code: "not_signed_in" });
    expect(env.seen).toEqual([]);
  });

  test("모양이 틀린 되받은 토큰은 저장하지 않는다", async () => {
    const env = await setup();
    env.setReturned([{ broker: "kiwoom", accessToken: "SYNTH-x" }]);
    expect(await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW)).toEqual({ ok: true, brokers: ["kiwoom"] });
    expect(env.saved).toEqual([]);
  });

  test("저장된 토큰 가운데 지금 키의 것과 만료 전인 것만 싣는다", async () => {
    const live = { ...(await (await setup()).token(KEY)), accessToken: "SYNTH-OLD" };
    const stale = { ...live, expiresAt: NOW };
    const orphan = { ...live, keyFingerprint: toBase64url(new Uint8Array(32)) };
    const env = await setup([KEY], [live, stale, orphan]);
    await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW);
    expect(env.seen[0]!.bundle.tokens).toEqual([live]);
  });

  test("다른 곳에서 쓰는 키, 믿을 수 없는 게이트웨이 키, 틀린 입장권, 빈 금고를 알린다", async () => {
    const env = await setup();
    env.setStatus(409);
    expect(await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW)).toEqual({ ok: false, code: "key_in_use" });
    expect(env.saved).toEqual([]);
    const other = await setup();
    expect(await connectKeys({ ...env.config, rootPublicKey: other.config.rootPublicKey }, env.keyring, fixture.ticket, env.fetcher, () => NOW)).toEqual({ ok: false, code: "gateway_key_untrusted" });
    expect(await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW + 600)).toEqual({ ok: false, code: "gateway_key_untrusted" });
    expect(await connectKeys(env.config, env.keyring, "nope", env.fetcher, () => NOW)).toEqual({ ok: false, code: "bad_ticket" });
    const empty = await setup([]);
    expect(await connectKeys(empty.config, empty.keyring, fixture.ticket, empty.fetcher, () => NOW)).toEqual({ ok: false, code: "no_keys" });
    expect(env.seen).toHaveLength(1);
  });

  test("게이트웨이 거절 refusal 상세와 상태 코드를 VaultFailure로 옮기고 칸이 없으면 rejected로 물러난다", () => {
    expect(mapGatewayRejection(502, { code: "auth_blocked", refusal: "ip_not_registered" })).toBe("ip_not_registered");
    expect(mapGatewayRejection(502, { code: "auth_blocked", refusal: "key_rejected" })).toBe("key_rejected");
    expect(mapGatewayRejection(502, { code: "broker_unavailable", refusal: "broker_down" })).toBe("broker_unavailable");
    expect(mapGatewayRejection(502, { code: "broker_unavailable" })).toBe("broker_unavailable");
    expect(mapGatewayRejection(502, { code: "rate_limited" })).toBe("broker_unavailable");
    expect(mapGatewayRejection(502, { code: "auth_blocked" })).toBe("rejected");
    expect(mapGatewayRejection(401, { code: "bad_signature" })).toBe("bad_ticket");
    expect(mapGatewayRejection(429, { code: "rate_limited" })).toBe("busy");
    expect(mapGatewayRejection(503, { code: "cell_full" })).toBe("cell_full");
    expect(mapGatewayRejection(503, { code: "gateway_off" })).toBe("gateway_unreachable");
    expect(mapGatewayRejection(503, null)).toBe("gateway_unreachable");
    expect(mapGatewayRejection(409, { code: "key_in_use" })).toBe("key_in_use");
    expect(mapGatewayRejection(500, null)).toBe("rejected");
  });

  test("금고 설정은 모드에 따라 직결은 앱 출처만, 게이트웨이 모드는 https 게이트웨이와 루트 키까지 받는다", () => {
    const root = toBase64url(new Uint8Array(65).fill(4));
    expect(parseConfig({ appOrigin: "https://tikk.trading", gatewayUrl: "https://gw.tikk.trading/", rootPublicKey: root })).toEqual({ direct: false, appOrigin: "https://tikk.trading", gatewayUrl: "https://gw.tikk.trading", rootPublicKey: root });
    expect(parseConfig({ direct: true, appOrigin: "https://tikk.trading" })).toEqual({ direct: true, appOrigin: "https://tikk.trading" });
    expect(parseConfig({ direct: "on", appOrigin: "https://tikk.trading" })).toBeNull();
    for (const bad of [{ appOrigin: "https://tikk.trading/", gatewayUrl: "https://gw.tikk.trading", rootPublicKey: root }, { appOrigin: "https://tikk.trading", gatewayUrl: "http://gw.tikk.trading", rootPublicKey: root }, { appOrigin: "https://tikk.trading", gatewayUrl: "https://gw.tikk.trading", rootPublicKey: "AA" }, { direct: true, appOrigin: "https://tikk.trading/" }, null]) expect(parseConfig(bad)).toBeNull();
  });
});

describe("모으기 임대 봉투", () => {
  test("키와 주문 허용을 게이트웨이 임대 키로만 열리는 봉투에 봉하고, 키는 평문으로 나가지 않는다", async () => {
    const env = await setup();
    const outcome = await sealLease(env.config, env.keyring, fixture.ticket, NOW + 30 * 86_400, true, env.fetcher, () => NOW);
    if (!outcome.ok) throw new Error(outcome.code);
    const envelope = envelopeFromBase64url(outcome.envelope);
    expect([envelope.purpose, envelope.recipient, envelope.expiresAt]).toEqual(["lease_to_gateway", 9, NOW + 30 * 86_400]);
    expect(outcome.envelope).not.toMatch(/SYNTH/);
    const plain = await open(env.gateway.privateKey, env.gatewayPublic, HPKE_INFO.lease_to_gateway, envelopeAad(envelope, ticketParty(fixture.ticket)), envelope);
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({ keys: [KEY], orderAllowed: true });
  });

  test("90일을 넘거나 지난 만료, 다른 계정, 빈 금고는 봉하지 않는다", async () => {
    const env = await setup();
    expect(await sealLease(env.config, env.keyring, fixture.ticket, NOW + LEASE_MAX_LIFETIME_SECS + 1, true, env.fetcher, () => NOW)).toEqual({ ok: false, code: "bad_lease" });
    expect(await sealLease(env.config, env.keyring, fixture.ticket, NOW, true, env.fetcher, () => NOW)).toEqual({ ok: false, code: "bad_lease" });
    env.setSession(toBase64url(new Uint8Array(16).fill(2)));
    expect(await sealLease(env.config, env.keyring, fixture.ticket, NOW + 86_400, true, env.fetcher, () => NOW)).toEqual({ ok: false, code: "account_mismatch" });
    const empty = await setup([]);
    expect(await sealLease(empty.config, empty.keyring, fixture.ticket, NOW + 86_400, true, empty.fetcher, () => NOW)).toEqual({ ok: false, code: "no_keys" });
  });
});

describe("금고 메시지", () => {
  test("명령은 연결·해제·잠금·상태·보기·임대와 동기화 봉하기·풀기, 엔진 포트(인사·허용 목록 명령·서명된 주문과 감사 응답)이고, 키나 토큰을 평문으로 돌려주는 명령은 없다", () => {
    expect([...VAULT_COMMANDS].sort()).toEqual(["connect", "disconnect", "engine_hello", "lease", "lock", "public_ip", "shell_bridge", "status", "sync_open", "sync_seal", "view"]);
    expect(parseCommand({ type: "view", id: 10, view: "keys" })).toEqual({ type: "view", id: 10, view: "keys" });
    expect(parseCommand({ type: "view", id: 11, view: "sync" })).toEqual({ type: "view", id: 11, view: "sync" });
    expect(parseCommand({ type: "view", id: 12, view: "list" })).toEqual({ type: "view", id: 12, view: "list" });
    expect(parseCommand({ type: "view", id: 13, view: "dump" })).toEqual({ type: "unknown", id: 13 });
    expect(parseCommand({ type: "sync_seal", id: 6, version: 2 })).toEqual({ type: "sync_seal", id: 6, version: 2 });
    expect(parseCommand({ type: "sync_seal", id: 7, version: 0 })).toEqual({ type: "unknown", id: 7 });
    expect(parseCommand({ type: "sync_seal", id: 8, version: 1, password: "x" })).toEqual({ type: "sync_seal", id: 8, version: 1 });
    expect(parseCommand({ type: "sync_open", id: 9, blob: { format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "s", iv: "i", ciphertext: "c".repeat(12 * 1024 + 1) } })).toEqual({ type: "unknown", id: 9 });
    expect(parseCommand({ type: "lease", id: 4, ticket: "t", expiresAt: 5, orderAllowed: true })).toEqual({ type: "lease", id: 4, ticket: "t", expiresAt: 5, orderAllowed: true });
    expect([...DIRECT_VAULT_COMMANDS].sort()).toEqual(["disconnect", "engine_hello", "lock", "public_ip", "shell_bridge", "status", "sync_open", "sync_seal", "view"]);
    expect(parseCommand({ type: "connect", id: 20, ticket: "t" }, "direct")).toEqual({ type: "unknown", id: 20 });
    expect(parseCommand({ type: "lease", id: 21, ticket: "t", expiresAt: 5, orderAllowed: true }, "direct")).toEqual({ type: "unknown", id: 21 });
    expect(parseCommand({ type: "status", id: 22 }, "direct")).toEqual({ type: "status", id: 22 });
    expect(parseCommand({ type: "lease", id: 5, ticket: "t", expiresAt: 1.5, orderAllowed: true })).toEqual({ type: "unknown", id: 5 });
    for (const type of ["export", "keys", "tokens", "get", "read", "dump"]) expect(parseCommand({ type, id: 1 })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "connect", id: 2, ticket: "t" })).toEqual({ type: "connect", id: 2, ticket: "t" });
    expect(parseCommand({ type: "connect", id: 3 })).toEqual({ type: "unknown", id: 3 });
    expect(parseCommand({ type: "status" })).toBeNull();
    expect(parseCommand("status")).toBeNull();
  });
});

describe("HTS ID", () => {
  test("한국투자 키에만, 영문·숫자 16자까지 받고 키 묶음에 그대로 싣는다", async () => {
    const { validHtsId } = await import("./store");
    expect(validHtsId("kis", "trader01")).toBe(true);
    expect(validHtsId("kis", "")).toBe(true);
    expect(validHtsId("kiwoom", "")).toBe(true);
    for (const [broker, value] of [["kiwoom", "trader01"], ["kis", "has space"], ["kis", "a".repeat(17)], ["kis", "한글"]] as const) expect(validHtsId(broker, value)).toBe(false);
    const { validAccountNo } = await import("./store");
    for (const value of ["", "12345678-01", "1234567801"]) expect(validAccountNo("kis", value)).toBe(true);
    for (const [broker, value] of [["kiwoom", "1234567801"], ["kis", "123"], ["kis", "12-34"], ["kis", "12345678901"]] as const) expect(validAccountNo(broker, value)).toBe(false);
    const kis: StoredKey = { broker: "kis", label: "한투", appKey: "SYNTH-APPKEY-2", appSecret: "SYNTH-SECRET-2", htsId: "trader01" };
    const env = await setup([kis]);
    await connectKeys(env.config, env.keyring, fixture.ticket, env.fetcher, () => NOW);
    expect(env.seen[0]!.bundle.keys).toEqual([kis]);
  });
});
