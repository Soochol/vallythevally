import { describe, expect, test } from "vitest";
import { VaultClient, type VaultWindow } from "./client";
import { manageVaultUrl } from "./KeyConnectPanel";
import { vaultLocation } from "./config";

const ORIGIN = "https://vault.example";
const STATUS = { keys: 1, brokers: ["kiwoom" as const], connected: true };

test("금고 응답은 금고 출처와 그 창에서 온 것만 받는다", async () => {
  const posted: [unknown, string][] = [];
  const vault: VaultWindow = { postMessage: (message, origin) => posted.push([message, origin]) };
  const client = new VaultClient(() => vault, ORIGIN);
  const ready: unknown[] = [];
  client.onReady((status) => ready.push(status));
  const reply = client.request({ type: "status" });
  expect(posted).toEqual([[{ type: "status", id: 1 }, ORIGIN]]);
  client.receive({ origin: "https://evil.example", source: vault as unknown as MessageEventSource, data: { type: "result", id: 1, status: { ...STATUS, keys: 9 } } });
  client.receive({ origin: ORIGIN, source: {} as MessageEventSource, data: { type: "result", id: 1, status: { ...STATUS, keys: 8 } } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "ready", status: STATUS } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "result", id: 1, status: STATUS } });
  await expect(reply).resolves.toEqual({ type: "result", id: 1, status: STATUS });
  expect(ready).toEqual([STATUS]);
});

test("changed 이벤트는 reason에 따라 key_saved와 key_removed 구독자를 갈라 부른다", () => {
  const vault: VaultWindow = { postMessage: () => {} };
  const client = new VaultClient(() => vault, ORIGIN);
  const saved: number[] = [];
  const removed: number[] = [];
  client.onKeySaved((status) => saved.push(status.keys));
  client.onKeyRemoved((status) => removed.push(status.keys));
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "changed", reason: "key_saved", status: { ...STATUS, keys: 2 } } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "changed", reason: "key_removed", status: { ...STATUS, keys: 1 } } });
  expect(saved).toEqual([2]);
  expect(removed).toEqual([1]);
});

test("금고 주소는 https이거나 loopback의 http만 받고 manage 모드 쿼리를 붙일 수 있다", () => {
  expect(vaultLocation("https://vault.tikk.trading/vault.html")).toEqual({ url: "https://vault.tikk.trading/vault.html", origin: "https://vault.tikk.trading" });
  expect(vaultLocation("http://127.0.0.1:9/vault.html")?.origin).toBe("http://127.0.0.1:9");
  expect(manageVaultUrl("https://vault.tikk.trading/vault.html")).toBe("https://vault.tikk.trading/vault.html?mode=manage");
  for (const bad of [null, "", "x", "http://vault.tikk.trading/vault.html", "javascript:alert(1)"]) expect(vaultLocation(bad)).toBeNull();
});

test("prompt 이벤트는 신뢰 출처·창의 boolean open만 전달한다", () => {
  const vault: VaultWindow = { postMessage: () => {} };
  const client = new VaultClient(() => vault, ORIGIN);
  const prompts: boolean[] = [];
  client.onPrompt((open) => prompts.push(open));
  client.receive({ origin: "https://evil.example", source: vault as unknown as MessageEventSource, data: { type: "prompt", open: true } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "prompt", open: "yes" } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "prompt", open: true } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "prompt", open: false } });
  expect(prompts).toEqual([true, false]);
});

describe("키 삭제 뒤 임대 끝내기", () => {
  test("임대 끄기가 실패하면 몇 번 다시 시도하고, 끝내 실패하면 false를 돌려준다", async () => {
    const { END_LEASE_ATTEMPTS, endActorAndLease } = await import("./KeyConnectPanel");
    let calls = 0;
    const pauses: number[] = [];
    const ended = await endActorAndLease(async () => { calls++; throw new Error("503"); }, async (ms) => void pauses.push(ms));
    expect(ended).toBe(false);
    expect(calls).toBe(END_LEASE_ATTEMPTS);
    expect(pauses).toEqual([1000, 2000]);
    let second = 0;
    expect(await endActorAndLease(async () => { second++; if (second === 1) throw new Error("503"); }, async () => {})).toBe(true);
  });

  test("게이트웨이 분리가 답하지 않아도 서버 임대는 바로 끝낸다", async () => {
    const { endActorAndLease } = await import("./KeyConnectPanel");
    let ended = false;
    const hanging = () => new Promise<never>(() => {});
    expect(await endActorAndLease(async () => void (ended = true), async () => {}, hanging)).toBe(true);
    expect(ended).toBe(true);
    expect(await endActorAndLease(async () => {}, async () => {}, () => Promise.reject(new Error("끊김")))).toBe(true);
  });
});
