import { describe, expect, test } from "vitest";
import fixture from "./hpke.fixture.json";
import { buffer, fromBase64url, toBase64url, utf8 } from "./bytes";
import { certificateSigningInput, verifyGatewayKey } from "./certificate";
import { decodeEnvelope, encodeEnvelope, envelopeAad, envelopeFromBase64url, envelopeToBase64url, HPKE_INFO, ticketParty } from "./envelope";
import { open, seal } from "./hpke";

const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

async function vaultPrivateKey(): Promise<CryptoKey> {
  const pub = hex(fixture.vaultPublic);
  const jwk = { kty: "EC", crv: "P-256", d: toBase64url(hex(fixture.vaultPrivate)), x: toBase64url(pub.slice(1, 33)), y: toBase64url(pub.slice(33)) };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

describe("HPKE 봉투", () => {
  test("게이트웨이(Rust)가 금고로 봉한 토큰을 연다", async () => {
    const envelope = envelopeFromBase64url(fixture.tokensEnvelope);
    expect(envelope.purpose).toBe("tokens_to_vault");
    const party = ticketParty(fixture.ticket);
    const plaintext = await open(await vaultPrivateKey(), hex(fixture.vaultPublic), HPKE_INFO.tokens_to_vault, envelopeAad(envelope, party), envelope);
    expect(JSON.parse(new TextDecoder().decode(plaintext))).toEqual(fixture.tokensPlaintext);
  });

  test("다른 계정의 AAD나 바뀐 암호문으로는 열리지 않는다", async () => {
    const envelope = envelopeFromBase64url(fixture.tokensEnvelope);
    const party = ticketParty(fixture.ticket);
    const other = { ...party, account: new Uint8Array(16).fill(2) };
    const key = await vaultPrivateKey();
    await expect(open(key, hex(fixture.vaultPublic), HPKE_INFO.tokens_to_vault, envelopeAad(envelope, other), envelope)).rejects.toThrow();
    const tampered = { ...envelope, ciphertext: Uint8Array.from(envelope.ciphertext, (byte, i) => (i === 0 ? byte ^ 1 : byte)) };
    await expect(open(key, hex(fixture.vaultPublic), HPKE_INFO.tokens_to_vault, envelopeAad(envelope, party), tampered)).rejects.toThrow();
    await expect(open(key, hex(fixture.vaultPublic), HPKE_INFO.keys_to_gateway, envelopeAad(envelope, party), envelope)).rejects.toThrow();
  });

  test("금고가 봉한 키 봉투는 평문 키를 싣지 않고, 같은 바이트로 다시 읽힌다", () => {
    const bytes = fromBase64url(fixture.keysEnvelope);
    expect(new TextDecoder("latin1").decode(bytes)).not.toContain("SYNTH-");
    const envelope = decodeEnvelope(bytes);
    expect(envelope).toMatchObject({ purpose: "keys_to_gateway", recipient: fixture.gatewayRecipient, expiresAt: 1_795_000_060 });
    expect(toBase64url(encodeEnvelope(envelope))).toBe(fixture.keysEnvelope);
    expect(envelopeToBase64url(envelopeFromBase64url(fixture.tokensEnvelope))).toBe(fixture.tokensEnvelope);
  });

  test("새 키 쌍으로 봉하고 연다", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const recipient = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const aad = utf8("aad");
    const sealed = await seal(recipient, HPKE_INFO.keys_to_gateway, aad, utf8("평문"));
    expect(sealed.enc).toHaveLength(65);
    expect(new TextDecoder().decode(await open(pair.privateKey, recipient, HPKE_INFO.keys_to_gateway, aad, sealed))).toBe("평문");
  });

  test("입장권에서 계정·기기 키·셀을 읽는다", () => {
    const party = ticketParty(fixture.ticket);
    expect([...party.account]).toEqual(new Array(16).fill(1));
    expect([...party.deviceKey]).toEqual(new Array(32).fill(1));
    expect(party.cell).toBe(3);
    expect(() => ticketParty("bm9wZQ.x")).toThrow();
  });

  test("형식이 틀린 봉투는 읽지 않는다", () => {
    const bytes = fromBase64url(fixture.keysEnvelope);
    expect(() => decodeEnvelope(bytes.slice(0, bytes.length - 1))).toThrow();
    expect(() => decodeEnvelope(Uint8Array.from(bytes, (b, i) => (i === 0 ? 2 : b)))).toThrow();
    expect(() => decodeEnvelope(Uint8Array.from(bytes, (b, i) => (i === 2 ? 0x11 : b)))).toThrow();
  });
});

describe("게이트웨이 키 인증서", () => {
  test("루트 키가 서명한, 만료 전 인증서만 믿는다", async () => {
    const root = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const rootPublic = new Uint8Array(await crypto.subtle.exportKey("raw", root.publicKey));
    const publicKey = hex(fixture.gatewayPublic);
    const sign = async (recipient: number, notAfter: number) => toBase64url(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, root.privateKey, buffer(certificateSigningInput(recipient, publicKey, notAfter)))));
    const certificate = { recipient: 9, publicKey: toBase64url(publicKey), notAfter: 2_000, signature: await sign(9, 2_000) };
    expect(await verifyGatewayKey(certificate, rootPublic, 1_999)).toEqual({ recipient: 9, publicKey });
    expect(await verifyGatewayKey(certificate, rootPublic, 2_000)).toBeNull();
    expect(await verifyGatewayKey({ ...certificate, recipient: 8 }, rootPublic, 1_000)).toBeNull();
    expect(await verifyGatewayKey({ ...certificate, notAfter: 3_000 }, rootPublic, 1_000)).toBeNull();
    const other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    expect(await verifyGatewayKey(certificate, new Uint8Array(await crypto.subtle.exportKey("raw", other.publicKey)), 1_000)).toBeNull();
    expect(await verifyGatewayKey({ ...certificate, publicKey: "!!" }, rootPublic, 1_000)).toBeNull();
    expect(await verifyGatewayKey({ ...certificate, notAfter: 1.5 }, rootPublic, 1)).toBeNull();
  });
});
