import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useAccountStore } from "../stores/account";
import { directOrdersEnabled, ordersRuntime, resetOrdersRuntime } from "./start";

vi.mock("../feed/ticket", async (original) => ({
  ...(await original<typeof import("../feed/ticket")>()),
  browserDeviceSigner: () => ({ publicKey: async () => new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64).fill(1) }),
}));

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
  useAccountStore.setState({ status: null, screenAccount: null });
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

test("주문이 기기 키를 묶을 때 화면의 계정을 싣고, 계정이 바뀌어 거절되면 주문 확인을 다시 보내지 않는다", async () => {
  const sent: [string, string | null][] = [];
  useAccountStore.setState({ status: { state: "signed_out" }, screenAccount: "screen-account" });
  vi.stubGlobal("document", doc({ "tikk-direct": "on", "tikk-vault": VAULT }));
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/v1/session") return Response.json({}, { status: 401 });
    sent.push([path, new Headers(init?.headers).get("x-vally-account")]);
    return Response.json({ code: path === "/v1/device-key" ? "account_changed" : "device_key_required", message: "" }, { status: 409 });
  });
  await expect(ordersRuntime()!.orders.resolveUnresolved("0123456789abcdef", null)).resolves.toBe(false);
  expect(sent).toEqual([["/v1/orders/result?ledger=1", null], ["/v1/device-key", "screen-account"]]);
});
