import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { directOrdersEnabled, ordersRuntime, resetOrdersRuntime } from "./start";

const doc = (metas: Record<string, string>): Pick<Document, "querySelector"> => ({
  querySelector: ((selector: string) => {
    const name = /name="([^"]+)"/.exec(selector)?.[1] ?? "";
    return name in metas ? ({ content: metas[name] } as HTMLMetaElement) : null;
  }) as Document["querySelector"],
});

const GATEWAY = "wss://gw.example/ws";
const VAULT = "https://vault.example/";

beforeEach(() => resetOrdersRuntime());
afterEach(() => {
  resetOrdersRuntime();
  vi.unstubAllGlobals();
});

test("직결과 금고 meta가 모두 있을 때만 주문 런타임을 켠다", () => {
  expect(directOrdersEnabled(doc({ "tikk-gw": GATEWAY }))).toBe(false);
  expect(directOrdersEnabled(doc({ "tikk-gw": GATEWAY, "tikk-vault": VAULT }))).toBe(false);
  expect(directOrdersEnabled(doc({ "tikk-gw": GATEWAY, "tikk-direct": "on", "tikk-vault": VAULT }))).toBe(true);
  expect(directOrdersEnabled(doc({ "tikk-direct": "on", "tikk-vault": VAULT }))).toBe(true);
  expect(directOrdersEnabled(doc({ "tikk-vault": VAULT }))).toBe(false);
  expect(directOrdersEnabled(doc({ "tikk-direct": "on" }))).toBe(false);
  expect(directOrdersEnabled(doc({}))).toBe(false);
});

test("주문 런타임을 켜도 WebSocket·SharedWorker·요청을 만들지 않는다", () => {
  const socket = vi.fn();
  const worker = vi.fn();
  const request = vi.fn();
  vi.stubGlobal("WebSocket", socket);
  vi.stubGlobal("SharedWorker", worker);
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("document", doc({ "tikk-gw": GATEWAY, "tikk-direct": "on", "tikk-vault": VAULT }));
  expect(ordersRuntime()).not.toBeNull();
  expect(socket).not.toHaveBeenCalled();
  expect(worker).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
