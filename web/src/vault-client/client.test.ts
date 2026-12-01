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

test("금고 주소는 https이거나 loopback의 http만 받는다", () => {
  expect(vaultLocation("https://vault.tikk.trading/vault.html")).toEqual({ url: "https://vault.tikk.trading/vault.html", origin: "https://vault.tikk.trading" });
  expect(vaultLocation("http://127.0.0.1:9/vault.html")?.origin).toBe("http://127.0.0.1:9");
  for (const bad of [null, "", "x", "http://vault.tikk.trading/vault.html", "javascript:alert(1)"]) expect(vaultLocation(bad)).toBeNull();
});
