import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OrdersClient } from "./client";
import { CLOSED_OUTCOME, closedWorkerLink, closedPageLife } from "./closed";
import { ordersRuntime, resetOrdersRuntime, runtimeKindOf } from "./start";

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

describe("게이트웨이 런타임 종류", () => {
  test("tikk-gw meta가 있어도 게이트웨이 런타임을 띄우지 않는다", () => {
    expect(runtimeKindOf(doc({ "tikk-gw": GATEWAY }))).toBe("none");
    expect(runtimeKindOf(doc({ "tikk-gw": GATEWAY, "tikk-vault": VAULT }))).toBe("none");
    expect(runtimeKindOf(doc({ "tikk-gw": GATEWAY, "tikk-direct": "on", "tikk-vault": VAULT }))).toBe("closed");
    expect(runtimeKindOf(doc({ "tikk-direct": "on", "tikk-vault": VAULT }))).toBe("closed");
    expect(runtimeKindOf(doc({ "tikk-vault": VAULT }))).toBe("none");
    expect(runtimeKindOf(doc({ "tikk-direct": "on" }))).toBe("none");
    expect(runtimeKindOf(doc({}))).toBe("none");
  });

  test("tikk-gw meta가 있어도 직결 런타임만 뜨고 WebSocket이나 SharedWorker를 만들지 않는다", async () => {
    const socket = vi.fn();
    const worker = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    vi.stubGlobal("SharedWorker", worker);
    vi.stubGlobal("document", doc({ "tikk-gw": GATEWAY, "tikk-direct": "on", "tikk-vault": VAULT }));
    const rt = ordersRuntime();
    expect(rt).not.toBeNull();
    expect(socket).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
    expect(await rt!.client.call({ type: "accounts" })).toEqual(CLOSED_OUTCOME);
  });
});

describe("닫힌 게이트웨이", () => {
  function closedClient() {
    const tickets = vi.fn(() => Promise.reject(new Error("입장권 요청")));
    return { client: new OrdersClient(closedWorkerLink(), tickets, closedPageLife), tickets };
  }

  test("모든 호출이 기다림 없이 not_connected로 끝나고 입장권을 요청하지 않는다", async () => {
    const { client, tickets } = closedClient();
    const answers = await Promise.all([client.call({ type: "accounts" }), client.call({ type: "bars", target: { broker: "kiwoom", brokerAccount: "1" }, symbol: "005930", venue: "combined", period: "D", cursor: null } as never)]);
    expect(answers).toEqual([CLOSED_OUTCOME, CLOSED_OUTCOME]);
    expect(tickets).not.toHaveBeenCalled();
  });

  test("연결 상태는 키 없음이고 사건 구독은 해제 함수만 준다", () => {
    const { client } = closedClient();
    const seen: string[] = [];
    const stop = client.watchLink((view) => seen.push(view.link));
    expect(seen).toEqual(["no_keys"]);
    const stopAccount = client.watch({ broker: "kiwoom", brokerAccount: "1" }, () => {});
    expect(() => (stop(), stopAccount())).not.toThrow();
  });

  test("소켓과 공유 작업자를 만들지 않는다", () => {
    const socket = vi.fn();
    const worker = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    vi.stubGlobal("SharedWorker", worker);
    closedClient();
    expect(socket).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });
});
