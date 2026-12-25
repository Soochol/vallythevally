import { createHash, createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type BrowserContext, type FrameLocator, type Locator, type Page, type Route } from "@playwright/test";
import { concat, fromBase64url, i64le, toBase64url } from "../../src/vault/bytes";
import { vaultContentSecurityPolicy, vaultWorkerContentSecurityPolicy } from "../../src/vault/headers";
import type { VaultViewMode } from "../../src/vault/protocol";

export const VAULT_ORIGIN = "https://vault.tikk.test";

const VAULT_FRAME_SELECTOR = 'iframe[title="증권사 키 금고"]';

export interface ClickVaultButtonOptions {
  readonly pick?: "first" | "last";
  readonly waitHidden?: boolean;
}

export type VaultScreen = VaultViewMode | "add" | "key";

export interface VaultHeights {
  readonly frame: number;
  readonly content: number;
  readonly scrollable: number;
}

export async function vaultHeights(target: Page | Locator): Promise<VaultHeights> {
  const iframe = target.locator(VAULT_FRAME_SELECTOR);
  const [frame, inner] = await Promise.all([
    iframe.evaluate((node) => node.getBoundingClientRect().height),
    iframe.contentFrame().locator("#vault").evaluate((node) => ({
      content: Math.ceil(node.getBoundingClientRect().height),
      scrollable: node.ownerDocument.documentElement.scrollHeight - node.ownerDocument.documentElement.clientHeight,
    })),
  ]);
  return { frame, ...inner };
}

export async function expectVaultFitsContent(target: Page | Locator): Promise<void> {
  await expect
    .poll(async () => {
      const { frame, content, scrollable } = await vaultHeights(target);
      return content > 0 && scrollable === 0 && Math.abs(frame - content) < 1;
    })
    .toBe(true);
}

export async function waitVaultFrame(target: Page | Locator, view: VaultScreen): Promise<FrameLocator> {
  const iframe = target.locator(VAULT_FRAME_SELECTOR);
  await expect(iframe).toBeVisible();
  const frame = iframe.contentFrame();
  await expect(frame.locator("#vault")).toHaveAttribute("data-view", view);
  await expectVaultFitsContent(target);
  await iframe.evaluate(
    (node) =>
      new Promise<void>((resolve) => {
        const win = node.ownerDocument.defaultView!;
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
      }),
  );
  await frame.locator(":root").evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return frame;
}

export async function clickVaultButton(
  target: Page | Locator,
  view: VaultScreen,
  name: string | RegExp,
  options: ClickVaultButtonOptions = {},
): Promise<FrameLocator> {
  const frame = await waitVaultFrame(target, view);
  const buttons = frame.getByRole("button", { name });
  const button = options.pick === "first" ? buttons.first() : options.pick === "last" ? buttons.last() : buttons;
  if (options.waitHidden) {
    await expect(button).toBeVisible();
    await expect(async () => {
      if (await button.isVisible()) {
        await button.scrollIntoViewIfNeeded();
        await button.click({ timeout: 1_000 });
      }
      await expect(button).toBeHidden({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  } else {
    await button.scrollIntoViewIfNeeded();
    await button.click();
  }
  return frame;
}

export async function deleteVaultKey(target: Page | Locator, view: "key" | "keys"): Promise<void> {
  const frame = await clickVaultButton(target, view, view === "key" ? "키 삭제" : "삭제");
  const confirmation = frame.getByRole("group", { name: "이 키를 삭제할까요? 다시 쓰려면 키를 새로 등록해야 합니다." });
  await expect(confirmation.getByRole("button", { name: "취소" })).toBeFocused();
  await expectVaultFitsContent(target);
  await confirmation.getByRole("button", { name: "키 삭제" }).click();
  await expect(confirmation).toBeHidden();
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

const engineClockScript = (offsetMs: number, rate: number): string =>
  `{ const realNow = Date.now.bind(Date); const startMs = realNow(); Date.now = () => Math.floor(startMs + (realNow() - startMs) * ${rate}) + (${offsetMs}); const realTimer = setTimeout; globalThis.setTimeout = (run, ms, ...args) => realTimer(run, (ms ?? 0) / ${rate}, ...args); }\n`;

export interface BrokerEndpoints {
  readonly restUrl: string;
  readonly wsUrl: string;
  readonly connectSources: string;
  readonly auditUrl?: string;
}

function verifyDevice(publicKey: string, message: string, signature: string): boolean {
  const raw = fromBase64url(publicKey);
  if (raw.length !== 65 || raw[0] !== 4) return false;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: toBase64url(raw.slice(1, 33)), y: toBase64url(raw.slice(33)) }, format: "jwk" });
  return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(fromBase64url(signature)));
}

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body), headers });

export class SyntheticGateway {
  readonly received: readonly unknown[] = [];
  readonly gatewayRequests: string[] = [];
  direct = true;
  brokerEndpoints: BrokerEndpoints | null = null;
  engineClockOffsetMs = 0;
  engineClockRate = 1;
  readonly sessionOrigins: (string | undefined)[] = [];
  readonly blobRequests: { method: string; body: string }[] = [];
  blob: { blob: { version: number }; updatedAtMs: number } | null = null;
  private boundKey: string | null = null;
  private issued = 0;

  private constructor(private readonly appOrigin: string) {}

  static async install(context: BrowserContext, appOrigin: string): Promise<SyntheticGateway> {
    const gateway = new SyntheticGateway(appOrigin);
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
    await context.route("https://gw.tikk.test/**", (route) => {
      gateway.gatewayRequests.push(route.request().url());
      return route.abort();
    });
    await context.route(/\/v1\/(device-key|tickets)$/, (route) => gateway.serveTickets(route));
    await context.route(`${appOrigin}/v1/session`, (route) => gateway.serveSession(route));
    await context.route(`${appOrigin}/v1/session/logout-others`, (route) => {
      gateway.otherLogouts += 1;
      return route.fulfill({ status: 204 });
    });
    await context.route(`${appOrigin}/v1/vault-blob`, (route) => gateway.serveVaultBlob(route));
    await context.route(new RegExp(`^${appOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v1/audit(\\?.*)?$`), (route) => gateway.serveAudit(route));
    return gateway;
  }

  private async serveVault(route: Route): Promise<void> {
    const url = new URL(route.request().url());
    const isAppPath = url.pathname.startsWith("/app/");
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
      return json(route, 200, { direct: true, appOrigin: this.appOrigin, ...endpoints }, cacheHeaders);
    }
    const file = path.resolve(STATIC, `.${pathname}`);
    if (!file.startsWith(`${STATIC}${path.sep}`) || !(pathname === "/vault.html" || pathname.startsWith("/assets/"))) return route.fulfill({ status: 404 });
    const brokerSources = this.brokerEndpoints?.connectSources;
    const workerSources = [brokerSources, this.brokerEndpoints?.auditUrl].filter(Boolean).join(" ") || undefined;
    const csp = vaultContentSecurityPolicy(this.appOrigin, null, brokerSources, variant);
    const headers: Record<string, string> =
      pathname === "/vault.html"
        ? { ...cacheHeaders, "content-security-policy": csp, "origin-agent-cluster": "?1" }
        : { ...cacheHeaders, "content-security-policy": vaultWorkerContentSecurityPolicy(this.appOrigin, workerSources, variant) };
    const asset = await readVaultAsset(file);
    const shiftsClock = (this.engineClockOffsetMs !== 0 || this.engineClockRate !== 1) && pathname.startsWith("/assets/worker-");
    const body = shiftsClock ? Buffer.concat([Buffer.from(engineClockScript(this.engineClockOffsetMs, this.engineClockRate)), asset]) : asset;
    return route.fulfill({ status: 200, body, contentType: TYPES[path.extname(file)] ?? "application/octet-stream", headers });
  }

  otherDeviceDownloadAtMs: number | null = null;
  otherDeviceKeys: readonly string[] = ["OTHER-DEVICE-FINGERPRINT"];
  otherLogouts = 0;

  private async serveAudit(route: Route): Promise<void> {
    const atMs = this.otherDeviceDownloadAtMs;
    const entries = atMs === null ? [] : this.otherDeviceKeys.map((deviceKey, index) => ({ seq: index + 1, atMs, deviceKey, event: { type: "vault_sync", action: "downloaded", device: { os: "windows", app: "chrome" } } }));
    const records = entries.map((entry) => ({ seq: entry.seq, prevHash: "", hash: "", entry: JSON.stringify(entry) }));
    return json(route, 200, { account: toBase64url(new Uint8Array(16).fill(1)), records, cursor: records.length, more: false, headSeq: records.length, headHash: "" });
  }

  private async serveVaultBlob(route: Route): Promise<void> {
    const request = route.request();
    const body = request.postData() ?? "";
    this.blobRequests.push({ method: request.method(), body });
    const current = this.blob?.blob.version ?? 0;
    if (request.method() === "GET") return this.blob === null ? json(route, 404, { code: "not_found", message: "" }) : json(route, 200, this.blob);
    const sent = JSON.parse(body) as { readVersion: number; blob?: { version: number } };
    if (sent.readVersion !== current || (request.method() === "DELETE" && this.blob === null)) return json(route, 409, { code: "version_conflict", latestVersion: this.blob?.blob.version ?? null });
    if (request.method() === "DELETE") {
      this.blob = null;
      return route.fulfill({ status: 204 });
    }
    this.blob = { blob: sent.blob!, updatedAtMs: Date.now() };
    return json(route, 200, this.blob);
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
    if (!verifyDevice(this.boundKey, `tikk-ticket-request-v1\n${body.audience}\n${body.signedAtMs}`, body.signature)) return json(route, 401, { code: "bad_signature", message: "" });
    const issuedAt = Math.floor(Date.now() / 1000);
    const fingerprint = new Uint8Array(createHash("sha256").update(fromBase64url(this.boundKey)).digest());
    const claims = concat(Uint8Array.of(1, 1, 0, 0, 0), new Uint8Array(16).fill(1), fingerprint, new Uint8Array(16).fill(++this.issued), i64le(issuedAt), i64le(issuedAt + 60));
    const ticket = `${toBase64url(claims)}.${toBase64url(new Uint8Array(64))}`;
    return json(route, 200, { ticket, audience: body.audience, expiresAt: issuedAt + 60, cell: null });
  }
}
