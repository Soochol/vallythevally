import { expect, test } from "vitest";
import { VaultClient, type VaultWindow } from "./client";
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

test("changed 이벤트는 reason에 따라 key_saved와 key_removed 구독자를 갈라 부르고 다른 곳에서 바뀐 것인지 알린다", () => {
  const vault: VaultWindow = { postMessage: () => {} };
  const client = new VaultClient(() => vault, ORIGIN);
  const saved: unknown[] = [];
  const removed: unknown[] = [];
  client.onKeySaved((status, elsewhere) => saved.push([status.keys, elsewhere]));
  client.onKeyRemoved((status, elsewhere) => removed.push([status.keys, elsewhere]));
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "changed", reason: "key_saved", status: { ...STATUS, keys: 2 } } });
  client.receive({ origin: ORIGIN, source: vault as unknown as MessageEventSource, data: { type: "changed", reason: "key_removed", status: { ...STATUS, keys: 1 }, elsewhere: true } });
  expect(saved).toEqual([[2, false]]);
  expect(removed).toEqual([[1, true]]);
});

test("금고 주소는 https이거나 loopback의 http만 받는다", () => {
  expect(vaultLocation("https://vault.tikk.trading/vault.html")).toEqual({ url: "https://vault.tikk.trading/vault.html", origin: "https://vault.tikk.trading" });
  expect(vaultLocation("http://127.0.0.1:9/vault.html")?.origin).toBe("http://127.0.0.1:9");
  for (const bad of [null, "", "x", "http://vault.tikk.trading/vault.html", "javascript:alert(1)"]) expect(vaultLocation(bad)).toBeNull();
});

test("height 이벤트는 신뢰 출처·창의 0~4000 정수만 전달한다", () => {
  const vault: VaultWindow = { postMessage: () => {} };
  const client = new VaultClient(() => vault, ORIGIN);
  const heights: number[] = [];
  client.onHeight((px) => heights.push(px));
  const send = (px: unknown, origin = ORIGIN) => client.receive({ origin, source: vault as unknown as MessageEventSource, data: { type: "height", px } });
  send(320, "https://evil.example");
  for (const bad of [-1, 4001, 12.5, Number.NaN, Number.POSITIVE_INFINITY, "320", null, undefined]) send(bad);
  send(0);
  send(320);
  send(4000);
  expect(heights).toEqual([0, 320, 4000]);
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

test("색상 모드를 알면 view 요청에 싣고, 모드가 바뀌면 마지막 view를 새 모드로 다시 보낸다", () => {
  const posted: unknown[] = [];
  const vault: VaultWindow = { postMessage: (message) => posted.push(message) };
  const client = new VaultClient(() => vault, ORIGIN);
  void client.request({ type: "view", view: "keys", broker: "kiwoom" });
  void client.request({ type: "status" });
  client.setTheme("light");
  client.setTheme("light");
  void client.request({ type: "view", view: "key", key: "k".repeat(43) });
  client.setTheme("dark");
  expect(posted).toEqual([
    { type: "view", view: "keys", broker: "kiwoom", id: 1 },
    { type: "status", id: 2 },
    { type: "view", view: "keys", broker: "kiwoom", theme: "light", id: 3 },
    { type: "view", view: "key", key: "k".repeat(43), theme: "light", id: 4 },
    { type: "view", view: "key", key: "k".repeat(43), theme: "dark", id: 5 },
  ]);
});

test("view를 보낸 적이 없으면 모드가 바뀌어도 아무것도 보내지 않는다", () => {
  const posted: unknown[] = [];
  const client = new VaultClient(() => ({ postMessage: (message) => posted.push(message) }), ORIGIN);
  client.setTheme("light");
  client.setTheme("dark");
  expect(posted).toEqual([]);
});
