import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type BrowserContext, type FrameLocator, type Route } from "@playwright/test";
import { buffer, concat, fromBase64url, i64le, toBase64url, utf8 } from "../../src/vault/bytes";
import { certificateSigningInput } from "../../src/vault/certificate";
import { decodeEnvelope, encodeEnvelope, envelopeAad, HPKE_INFO, ticketParty } from "../../src/vault/envelope";
import { vaultContentSecurityPolicy, vaultWorkerContentSecurityPolicy } from "../../src/vault/headers";
import { open, seal } from "../../src/vault/hpke";

export const VAULT_ORIGIN = "https://vault.tikk.test";
export const GATEWAY_ORIGIN = "https://gw.tikk.test";

export async function submitVaultPrompt(vaultFrame: FrameLocator, name: string): Promise<void> {
  const submit = vaultFrame.getByRole("button", { name });
  await expect(async () => {
    if (await submit.isVisible()) await submit.click({ timeout: 1_000 });
    await expect(submit).toBeHidden({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}
const STATIC = path.resolve(process.env.VALLY_E2E_STATIC_DIR ?? "dist");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const vaultAssets = new Map<string, Buffer>();

async function readVaultAsset(file: string): Promise<Buffer> {
  const cached = vaultAssets.get(file);
  if (cached) return cached;
  const body = await readFile(file);
  vaultAssets.set(file, body);
  return body;
}

export interface BrokerEndpoints {
  readonly restUrl: string;
  readonly wsUrl: string;
  readonly connectSources: string;
  readonly auditUrl?: string;
}

export interface ReceivedKeys {
  readonly ticket: string;
  readonly origin: string | undefined;
  readonly body: Buffer;
  readonly bundle: { keys: { broker: string; label: string; appKey: string; appSecret: string }[]; tokens: { accessToken: string; proof: string }[]; tokenReturnKey: string };
}

function rawPublic(key: ReturnType<typeof createPublicKey>): Uint8Array {
  const jwk = key.export({ format: "jwk" });
  return concat(Uint8Array.of(4), fromBase64url(jwk.x ?? ""), fromBase64url(jwk.y ?? ""));
}

function verifyDevice(publicKey: string, message: string, signature: string): boolean {
  const raw = fromBase64url(publicKey);
  if (raw.length !== 65 || raw[0] !== 4) return false;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: toBase64url(raw.slice(1, 33)), y: toBase64url(raw.slice(33)) }, format: "jwk" });
  return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(fromBase64url(signature)));
}

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body), headers });

export class SyntheticGateway {
  readonly received: ReceivedKeys[] = [];
  readonly bodies: Buffer[] = [];
  readonly gatewayRequests: string[] = [];
  direct = false;
  refuseWith: { status: number; code: string } | null = null;
  brokerEndpoints: BrokerEndpoints | null = null;
  ticketAccount = 1;
  readonly sessionOrigins: (string | undefined)[] = [];
  readonly leases: { body: Buffer; envelope: string; bundle: unknown }[] = [];
  readonly blobRequests: { method: string; body: string }[] = [];
  blob: { blob: { version: number }; updatedAtMs: number } | null = null;
  private lastGwTicket = "";
  private leaseExpiresAtMs: number | null = null;
  private boundKey: string | null = null;
  private issued = 0;
  private gateway!: CryptoKeyPair;
  private gatewayPublic!: Uint8Array;
  private readonly root = generateKeyPairSync("ec", { namedCurve: "P-256" });

  private constructor(private readonly appOrigin: string) {}

  static async install(context: BrowserContext, appOrigin: string): Promise<SyntheticGateway> {
    const gateway = new SyntheticGateway(appOrigin);
    gateway.gateway = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    gateway.gatewayPublic = new Uint8Array(await crypto.subtle.exportKey("raw", gateway.gateway.publicKey));
    await context.addInitScript((url: string) => {
      const add = () => {
        if (!document.head) return false;
        if (document.querySelector('meta[name="tikk-vault"]')) return true;
        const meta = document.createElement("meta");
        meta.name = "tikk-vault";
        meta.content = url;
        document.head.append(meta);
        return true;
      };
      if (!add()) {
        const observer = new MutationObserver(() => {
          if (add()) observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
      }
    }, `${VAULT_ORIGIN}/vault.html`);
    await context.route(`${VAULT_ORIGIN}/**`, (route) => gateway.serveVault(route));
    await context.route(`${GATEWAY_ORIGIN}/**`, (route) => gateway.serveGateway(route));
    await context.route(/\/v1\/(device-key|tickets)$/, (route) => gateway.serveTickets(route));
    await context.route(`${appOrigin}/v1/session`, (route) => gateway.serveSession(route));
    await context.route(`${appOrigin}/v1/accumulate/lease`, (route) => gateway.serveLease(route));
    await context.route(`${appOrigin}/v1/vault-blob`, (route) => gateway.serveVaultBlob(route));
    await context.route(new RegExp(`^${appOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v1/audit(\\?.*)?$`), (route) => gateway.serveAudit(route));
    return gateway;
  }

  private async serveVault(route: Route): Promise<void> {
    const url = new URL(route.request().url());
    const isAppPath = url.pathname.startsWith("/app/");
    if (isAppPath && !this.direct) return route.fulfill({ status: 404 });
    const pathname = isAppPath ? url.pathname.slice("/app".length) : url.pathname;
    const variant = isAppPath ? "app" : "web";
    const cacheHeaders: Record<string, string> = isAppPath ? { "cache-control": "private", vary: "User-Agent" } : {};
    if (pathname === "/vault-config.json") {
      const endpoints = this.brokerEndpoints
        ? {
            kiwoomRestUrl: this.brokerEndpoints.restUrl,
            kiwoomWsUrl: this.brokerEndpoints.wsUrl,
            ...(this.brokerEndpoints.auditUrl ? { auditUrl: this.brokerEndpoints.auditUrl } : {}),
          }
        : {};
      if (this.direct) return json(route, 200, { direct: true, appOrigin: this.appOrigin, ...endpoints }, cacheHeaders);
      return json(route, 200, { appOrigin: this.appOrigin, gatewayUrl: GATEWAY_ORIGIN, rootPublicKey: toBase64url(rawPublic(this.root.publicKey)), ...endpoints }, cacheHeaders);
    }
    const file = path.resolve(STATIC, `.${pathname}`);
    if (!file.startsWith(`${STATIC}${path.sep}`) || !(pathname === "/vault.html" || pathname.startsWith("/assets/"))) return route.fulfill({ status: 404 });
    const brokerSources = this.brokerEndpoints?.connectSources;
    const workerSources = [brokerSources, this.brokerEndpoints?.auditUrl].filter(Boolean).join(" ") || undefined;
    const csp = vaultContentSecurityPolicy(this.appOrigin, this.direct ? null : GATEWAY_ORIGIN, brokerSources, variant);
    const headers: Record<string, string> =
      pathname === "/vault.html"
        ? { ...cacheHeaders, "content-security-policy": csp, "origin-agent-cluster": "?1" }
        : { ...cacheHeaders, "content-security-policy": vaultWorkerContentSecurityPolicy(this.appOrigin, workerSources, variant) };
    return route.fulfill({ status: 200, body: await readVaultAsset(file), contentType: TYPES[path.extname(file)] ?? "application/octet-stream", headers });
  }

  private async serveGateway(route: Route): Promise<void> {
    const request = route.request();
    this.gatewayRequests.push(request.url());
    const url = new URL(request.url());
    const cors = { "access-control-allow-origin": VAULT_ORIGIN, vary: "Origin" };
    if (url.pathname === "/v1/gateway-key") {
      const notAfter = Math.floor(Date.now() / 1000) + 600;
      const signature = sign("sha256", Buffer.from(certificateSigningInput(7, this.gatewayPublic, notAfter)), { key: this.root.privateKey, dsaEncoding: "ieee-p1363" });
      return json(route, 200, { recipient: 7, publicKey: toBase64url(this.gatewayPublic), notAfter, signature: toBase64url(new Uint8Array(signature)) }, cors);
    }
    if (url.pathname === "/v1/gateway-lease-key") {
      const notAfter = Math.floor(Date.now() / 1000) + 600;
      const signature = sign("sha256", Buffer.from(certificateSigningInput(77, this.gatewayPublic, notAfter)), { key: this.root.privateKey, dsaEncoding: "ieee-p1363" });
      return json(route, 200, { recipient: 77, publicKey: toBase64url(this.gatewayPublic), notAfter, signature: toBase64url(new Uint8Array(signature)) }, cors);
    }
    if (url.pathname !== "/v1/keys") return route.fulfill({ status: 404 });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-methods": "POST", "access-control-allow-headers": "authorization, content-type" } });
    const body = request.postDataBuffer() ?? Buffer.alloc(0);
    this.bodies.push(body);
    const ticket = (request.headers().authorization ?? "").replace(/^Bearer /, "");
    const party = ticketParty(ticket);
    const envelope = decodeEnvelope(new Uint8Array(body));
    const plain = await open(this.gateway.privateKey, this.gatewayPublic, HPKE_INFO.keys_to_gateway, envelopeAad(envelope, party), envelope);
    const bundle = JSON.parse(new TextDecoder().decode(plain)) as ReceivedKeys["bundle"];
    this.received.push({ ticket, origin: request.headers().origin, body, bundle });
    if (this.refuseWith) return json(route, this.refuseWith.status, { code: this.refuseWith.code }, cors);
    const tokens = await Promise.all(bundle.keys.map(async (key, index) => ({ broker: key.broker, keyFingerprint: toBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(concat(utf8("tikk-broker-key-v1\0"), Uint8Array.of(key.broker === "kis" ? 2 : 1), utf8(key.appKey)))))), accessToken: `SYNTH-TOKEN-${this.received.length}-${index}`, expiresAt: Math.floor(Date.now() / 1000) + 3600, proof: "synthetic-proof" })));
    const head = { purpose: "tokens_to_vault" as const, recipient: 0, expiresAt: Math.floor(Date.now() / 1000) + 120, nonce: crypto.getRandomValues(new Uint8Array(16)) };
    const sealed = await seal(fromBase64url(bundle.tokenReturnKey), HPKE_INFO.tokens_to_vault, envelopeAad(head, party), utf8(JSON.stringify({ tokens })));
    const brokers = [...new Set(bundle.keys.map((key) => key.broker))];
    return json(route, 200, { reply: { brokers, orderSwitch: false, lease: "grace_period" }, sealedTokens: toBase64url(encodeEnvelope({ ...head, ...sealed })) }, cors);
  }

  otherDeviceDownloadAtMs: number | null = null;

  private async serveAudit(route: Route): Promise<void> {
    const entries = this.otherDeviceDownloadAtMs === null ? [] : [{ seq: 1, atMs: this.otherDeviceDownloadAtMs, deviceKey: "OTHER-DEVICE-FINGERPRINT", event: { type: "vault_sync", action: "downloaded" } }];
    const records = entries.map((entry) => ({ seq: entry.seq, prevHash: "", hash: "", entry: JSON.stringify(entry) }));
    return json(route, 200, { records, cursor: records.length, more: false, headSeq: records.length, headHash: "" });
  }

  private async serveVaultBlob(route: Route): Promise<void> {
    const request = route.request();
    const body = request.postData() ?? "";
    this.blobRequests.push({ method: request.method(), body });
    const current = this.blob?.blob.version ?? 0;
    if (request.method() === "GET") return this.blob === null ? json(route, 404, { code: "not_found", message: "" }) : json(route, 200, this.blob);
    const sent = JSON.parse(body) as { readVersion: number; blob?: { version: number } };
    if (sent.readVersion !== current) return json(route, 409, { code: "version_conflict", latest: this.blob });
    if (request.method() === "DELETE") {
      this.blob = null;
      return route.fulfill({ status: 204 });
    }
    this.blob = { blob: sent.blob!, updatedAtMs: Date.now() };
    return json(route, 200, this.blob);
  }

  private async serveLease(route: Route): Promise<void> {
    const request = route.request();
    const view = () => ({ expiresAtMs: this.leaseExpiresAtMs, deviceKey: "AAAA", grantedAtMs: Date.now() });
    if (request.method() === "GET") return this.leaseExpiresAtMs === null ? json(route, 404, { code: "not_found", message: "" }) : json(route, 200, view());
    if (request.method() === "DELETE") {
      this.leaseExpiresAtMs = null;
      return route.fulfill({ status: 204 });
    }
    const body = request.postDataBuffer() ?? Buffer.alloc(0);
    const grant = JSON.parse(body.toString("utf8")) as { envelope: string; expiresAtMs: number };
    const envelope = decodeEnvelope(fromBase64url(grant.envelope));
    const plain = await open(this.gateway.privateKey, this.gatewayPublic, HPKE_INFO.lease_to_gateway, envelopeAad(envelope, ticketParty(this.lastGwTicket)), envelope);
    this.leases.push({ body, envelope: grant.envelope, bundle: JSON.parse(new TextDecoder().decode(plain)) });
    this.leaseExpiresAtMs = grant.expiresAtMs;
    return json(route, 200, view());
  }

  private async serveSession(route: Route): Promise<void> {
    const origin = route.request().headers().origin;
    this.sessionOrigins.push(origin);
    const cors: Record<string, string> = origin === VAULT_ORIGIN ? { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true", vary: "Origin" } : {};
    return json(route, 200, { account: toBase64url(new Uint8Array(16).fill(1)), provider: "google", createdAt: 1, deviceKeyBound: this.boundKey !== null }, cors);
  }

  private async serveTickets(route: Route): Promise<void> {
    const request = route.request();
    const body = request.postDataJSON() as { publicKey?: string; audience?: string; signedAtMs: number; signature: string };
    if (request.url().endsWith("/v1/device-key")) {
      const publicKey = body.publicKey ?? "";
      if (!verifyDevice(publicKey, `tikk-device-key-v1\n${publicKey}\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
      this.boundKey = publicKey;
      return json(route, 200, { provider: "google", createdAt: 1, deviceKeyBound: true });
    }
    if (this.boundKey === null) return json(route, 409, { code: "device_key_required", message: "" });
    const audience = body.audience === "gw" ? 2 : 1;
    if (!verifyDevice(this.boundKey, `tikk-ticket-request-v1\n${body.audience}\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
    const issuedAt = Math.floor(Date.now() / 1000);
    const fingerprint = new Uint8Array(createHash("sha256").update(fromBase64url(this.boundKey)).digest());
    const cell = audience === 2 ? Uint8Array.of(1, 3, 0) : Uint8Array.of(0, 0, 0);
    const claims = concat(Uint8Array.of(1, audience), cell, new Uint8Array(16).fill(this.ticketAccount), fingerprint, new Uint8Array(16).fill(++this.issued), i64le(issuedAt), i64le(issuedAt + 60));
    const ticket = `${toBase64url(claims)}.${toBase64url(new Uint8Array(64))}`;
    if (audience === 2) this.lastGwTicket = ticket;
    return json(route, 200, { ticket, audience: body.audience, expiresAt: issuedAt + 60, cell: audience === 2 ? 3 : null });
  }
}
