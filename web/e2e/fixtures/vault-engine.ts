import type { FrameLocator, Page } from "@playwright/test";
import { toBase64url } from "../../src/vault/bytes";
import { keyFingerprint } from "../../src/vault/store";
import { cell, expect } from "../harness";
import type { SyntheticKiwoom, SyntheticSocket } from "./kiwoom-direct/synthetic";
import { VAULT_ORIGIN } from "./vault";

export const ENGINE_VERSION = 1;
export const KEY_ONE = { label: "주계좌", appKey: "SYNTH-APPKEY-engine-one", appSecret: "SYNTH-SECRET-engine-one" };
export const KEY_TWO = { label: "보조계좌", appKey: "SYNTH-APPKEY-engine-two", appSecret: "SYNTH-SECRET-engine-two" };
export const MARKET_TYPES = ["0B", "0D", "0w", "0F"];

export type Reply = { type: string; [field: string]: unknown };

export const BROKER_BROWSER_ARGS = ["--ignore-certificate-errors", "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksForWorkers,PrivateNetworkAccessForWorkers,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults"];

export const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="엔진 시험 금고"]');

export const fingerprintOf = async (appKey: string) => toBase64url(await keyFingerprint({ broker: "kiwoom", appKey }));

export async function mountVault(page: Page): Promise<void> {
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

export const replies = (page: Page): Promise<Reply[]> => page.evaluate(() => (window as unknown as { vaultReplies: Reply[] }).vaultReplies.slice());

export const typed = async (page: Page, type: string) => (await replies(page)).filter((reply) => reply.type === type);

export async function post(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate(({ origin, message: body }) => document.querySelector("iframe")!.contentWindow!.postMessage(body, origin), { origin: VAULT_ORIGIN, message });
}

export async function saveVaultKey(page: Page, key: { label: string; appKey: string; appSecret: string }): Promise<void> {
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill(key.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(key.appKey);
  await frame.getByLabel("시크릿").fill(key.appSecret);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`키움 · ${key.label}`)).toBeVisible();
}

export async function openVaultWithTwoKeys(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await mountVault(page);
  await saveVaultKey(page, KEY_ONE);
  await saveVaultKey(page, KEY_TWO);
}

export async function startEngine(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await expect.poll(async () => (await typed(page, "engine_ready")).length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length).toBe(2);
}

export const ownerOf = (kiwoom: SyntheticKiwoom, appKey: string): SyntheticSocket => kiwoom.sockets.find((socket) => JSON.stringify(socket.trnm("LOGIN")).includes(appKey))!;

export const everything = (kiwoom: SyntheticKiwoom): string[] => kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));

export const wanted = (symbols: string[]) => symbols.flatMap((symbol) => MARKET_TYPES.map((type) => `${type}:${symbol}_AL`)).sort();

export const DEVICE_KEY = "D".repeat(43);
export const SIGNATURE = "S".repeat(86);
export const ACCOUNT = "5000000100";

export type AuditKind = "intent" | "result" | "switch" | "unresolved";
export interface AuditSeen {
  readonly id: number;
  readonly call: { kind: AuditKind; [field: string]: unknown };
}

export async function installAuditRelay(page: Page): Promise<void> {
  await page.evaluate(
    ({ origin }) => {
      const seen: unknown[] = [];
      const overrides: Record<string, { status: number; body: unknown }> = {};
      const win = window as unknown as { auditSeen: unknown[]; auditOverrides: typeof overrides };
      win.auditSeen = seen;
      win.auditOverrides = overrides;
      const defaults: Record<string, { status: number; body: unknown }> = {
        intent: { status: 200, body: { state: "recorded" } },
        result: { status: 204, body: null },
        switch: { status: 204, body: null },
        unresolved: { status: 200, body: { orders: [], claimed: [] } },
      };
      window.addEventListener("message", (event) => {
        if (event.origin !== origin) return;
        const data = event.data as { type?: string; id?: number; call?: { kind: string } };
        if (data.type !== "engine_audit" || data.id === undefined || !data.call) return;
        seen.push(data);
        const answer = overrides[data.call.kind] ?? defaults[data.call.kind]!;
        document.querySelector("iframe")!.contentWindow!.postMessage({ type: "engine_audit_reply", id: data.id, status: answer.status, body: answer.body }, origin);
      });
    },
    { origin: VAULT_ORIGIN },
  );
}

export const auditSeen = (page: Page): Promise<AuditSeen[]> => page.evaluate(() => (window as unknown as { auditSeen: AuditSeen[] }).auditSeen.slice());

export const auditOf = async (page: Page, kind: AuditKind): Promise<AuditSeen[]> => (await auditSeen(page)).filter((seen) => seen.call.kind === kind);

export async function answerAudit(page: Page, kind: AuditKind, answer: { status: number; body: unknown }): Promise<void> {
  await page.evaluate(({ kind: which, answer: value }) => ((window as unknown as { auditOverrides: Record<string, unknown> }).auditOverrides[which] = value), { kind, answer });
}

export const placeCommand = (overrides: Record<string, unknown> = {}) => ({
  type: "place",
  target: { broker: "kiwoom", brokerAccount: ACCOUNT },
  symbol: "005930",
  side: "buy",
  venue: "krx",
  price: { kind: "limit", price: 70_000 },
  quantity: 3,
  ...overrides,
});

export const signedOrder = (key: string, command: Record<string, unknown> = placeCommand()) => ({ deviceKey: DEVICE_KEY, command, idempotencyKey: key, signedAtMs: Date.now(), signature: SIGNATURE });

export const signedSwitch = (enabled: boolean) => ({ deviceKey: DEVICE_KEY, enabled, signedAtMs: Date.now(), signature: SIGNATURE });

export async function startTradingEngine(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await installAuditRelay(page);
  await startEngine(page, kiwoom);
  await expect.poll(async () => (await typed(page, "engine_event")).some((reply) => (reply.event as { type: string }).type === "key_account")).toBe(true);
}
