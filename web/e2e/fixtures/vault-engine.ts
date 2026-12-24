import type { FrameLocator, Page } from "@playwright/test";
import type { Broker } from "../../src/api/generated/contract/Broker";
import { BROKER_NAMES } from "../../src/lib/brokerNames";
import { toBase64url } from "../../src/vault/bytes";
import { keyFingerprint } from "../../src/vault/store";
import { cell, expect } from "../harness";
import type { SyntheticKiwoom, SyntheticSocket } from "./kiwoom-direct/synthetic";
import { VAULT_ORIGIN } from "./vault";

export const ENGINE_VERSION = 6;
export const KEY_ONE = { label: "주계좌", appKey: "SYNTH-APPKEY-engine-one", appSecret: "SYNTH-SECRET-engine-one" };
export const KEY_TWO = { label: "보조계좌", appKey: "SYNTH-APPKEY-engine-two", appSecret: "SYNTH-SECRET-engine-two" };
export const MARKET_TYPES = ["0B", "0D", "0w", "0F", "0E"];

export type Reply = { type: string; [field: string]: unknown };

import { BROKER_BROWSER_ARGS } from "./broker-args";
export { BROKER_BROWSER_ARGS };

export const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="엔진 시험 금고"]');

export const fingerprintOf = async (appKey: string) => toBase64url(await keyFingerprint({ broker: "kiwoom", appKey }));

export async function mountVault(page: Page): Promise<void> {
  await page.evaluate(
    async ({ origin }) => {
      const store: unknown[] = [];
      const frameStore: unknown[] = [];
      const portStore: unknown[] = [];
      const holder = window as unknown as { vaultReplies: unknown[]; frameReplies: unknown[]; portReplies: unknown[]; enginePort?: MessagePort };
      holder.vaultReplies = store;
      holder.frameReplies = frameStore;
      holder.portReplies = portStore;
      holder.enginePort = undefined;
      const iframe = document.createElement("iframe");
      iframe.title = "엔진 시험 금고";
      iframe.src = `${origin}/vault.html`;
      window.addEventListener("message", (event) => {
        if (event.origin !== origin || event.source !== iframe.contentWindow) return;
        frameStore.push(event.data);
        store.push(event.data);
        if (event.data && typeof event.data === "object" && (event.data as { type?: string }).type === "engine_port" && event.ports[0]) {
          const port = event.ports[0];
          holder.enginePort = port;
          port.onmessage = (portEvent) => {
            const data = portEvent.data as { type?: string; buffer?: ArrayBuffer };
            const entry = data.type === "market_bin" && data.buffer instanceof ArrayBuffer ? { ...data, buffer: undefined, bytes: Array.from(new Uint8Array(data.buffer)) } : data;
            portStore.push(entry);
            store.push(entry);
          };
          port.start();
        }
      });
      document.body.append(iframe);
    },
    { origin: VAULT_ORIGIN },
  );
  await expect.poll(() => frameReplies(page).then((all) => all.some((reply) => reply.type === "ready"))).toBe(true);
}

export const replies = (page: Page): Promise<Reply[]> => page.evaluate(() => (window as unknown as { vaultReplies: Reply[] }).vaultReplies.slice());

export const frameReplies = (page: Page): Promise<Reply[]> => page.evaluate(() => (window as unknown as { frameReplies: Reply[] }).frameReplies.slice());

export const portReplies = (page: Page): Promise<Reply[]> => page.evaluate(() => (window as unknown as { portReplies: Reply[] }).portReplies.slice());

export const typed = async (page: Page, type: string) => (await replies(page)).filter((reply) => reply.type === type);

export const portTyped = async (page: Page, type: string) => (await portReplies(page)).filter((reply) => reply.type === type);

export async function post(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate(({ origin, message: body }) => document.querySelector<HTMLIFrameElement>('iframe[title="엔진 시험 금고"]')!.contentWindow!.postMessage(body, origin), { origin: VAULT_ORIGIN, message });
}

export async function postPort(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate((body) => {
    const port = (window as unknown as { enginePort?: MessagePort }).enginePort;
    if (!port) throw new Error("enginePort not attached");
    port.postMessage(body);
  }, message);
}

export async function saveVaultKey(page: Page, key: { broker?: Broker; label: string; appKey: string; appSecret: string; accountNo?: string }): Promise<void> {
  const frame = vault(page);
  if (key.broker) await frame.getByLabel("증권사").selectOption(key.broker);
  await frame.getByRole("textbox", { name: "키 이름" }).fill(key.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(key.appKey);
  await frame.getByLabel("시크릿").fill(key.appSecret);
  if (key.accountNo) await frame.getByRole("textbox", { name: "계좌번호" }).fill(key.accountNo);
  await frame.getByRole("button", { name: "키 저장" }).click();
  const brokerShort = BROKER_NAMES[key.broker ?? "kiwoom"].shortName;
  await expect(frame.getByText(`${brokerShort} · ${key.label}`)).toBeVisible();
}

export async function openVaultWithTwoKeys(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await mountVault(page);
  await saveVaultKey(page, KEY_ONE);
  await saveVaultKey(page, KEY_TWO);
}

export async function startEngine(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  await post(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await expect.poll(async () => (await portTyped(page, "ready")).length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length).toBe(2);
}

export const ownerOf = (kiwoom: SyntheticKiwoom, appKey: string): SyntheticSocket => {
  const matches = (socket: SyntheticSocket) => JSON.stringify(socket.trnm("LOGIN")).includes(appKey);
  return kiwoom.liveSockets().find(matches) ?? kiwoom.sockets.find(matches)!;
};

export const everything = (kiwoom: SyntheticKiwoom): string[] => kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));

export const wanted = (symbols: string[]) => symbols.flatMap((symbol) => MARKET_TYPES.map((type) => `${type}:${symbol}_AL`)).sort();

export const DEVICE_KEY = "D".repeat(43);
export const SIGNATURE = "S".repeat(86);
export const ACCOUNT = "5000000100";
export const userTail = (account: string): string => account.replace(/-/g, "").slice(6, 8);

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


export async function startTradingEngine(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await startEngine(page, kiwoom);
  await expect.poll(async () => (await typed(page, "event")).some((reply) => (reply.event as { type: string }).type === "key_account")).toBe(true);
}
