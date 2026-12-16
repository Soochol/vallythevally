import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../api/serverMode";
import { CLEAR_KEYS_UNCONNECTED_REASON, installDirectControls, type DirectControls } from "../feed/direct/controls";
import { useAccountStore } from "../stores/account";
import { logoutPublic } from "./accountActions";

const SIGNED_IN = {
  state: "signed_in" as const,
  provider: "google" as const,
  accountId: "acct-1",
  signedInAt: 100,
  sync: { state: "running" as const, lastSuccessAt: 100, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const controlsWith = (clearKeys: DirectControls["clearKeys"]): DirectControls => ({
  takeover: () => {},
  keepOff: () => {},
  resume: () => {},
  retry: () => {},
  reconnect: () => {},
  checkIp: async () => null,
  clearKeys,
});

beforeEach(() => {
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: SIGNED_IN });
  installDirectControls(null);
});

afterEach(() => {
  installDirectControls(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("logoutPublic", () => {
  test("clearDeviceKeys가 false이거나 생략되면 키를 지우지 않고 로그아웃 POST 뒤 signed_out으로 바꾼다", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const clearKeys = vi.fn(async () => undefined);
    installDirectControls(controlsWith(clearKeys));

    await logoutPublic({ clearDeviceKeys: false });

    expect(clearKeys).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("/v1/session/logout");
    expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
  });

  test("clearDeviceKeys가 true이고 키 삭제가 성공하면 키 삭제 뒤 로그아웃 POST와 signed_out 전환이 순서대로 일어난다", async () => {
    const order: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      order.push(`fetch:${url}`);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const clearKeys = vi.fn(async () => {
      order.push("clearKeys");
    });
    installDirectControls(controlsWith(clearKeys));

    await logoutPublic({ clearDeviceKeys: true });

    expect(order).toEqual(["clearKeys", "fetch:/v1/session/logout"]);
    expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
  });

  test("clearDeviceKeys가 true인데 키 삭제가 실패하면 예외를 던지고 로그아웃 POST와 signed_out 전환을 하지 않는다", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const clearKeys = vi.fn(async () => {
      throw new Error("브라우저 금고에서 키를 지우지 못했습니다.");
    });
    installDirectControls(controlsWith(clearKeys));

    await expect(logoutPublic({ clearDeviceKeys: true })).rejects.toThrow("브라우저 금고에서 키를 지우지 못했습니다.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useAccountStore.getState().status).toEqual(SIGNED_IN);
  });

  test("금고 컨트롤이 없으면 미연결 사유로 실패하고 로그아웃하지 않는다", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(logoutPublic({ clearDeviceKeys: true })).rejects.toThrow(CLEAR_KEYS_UNCONNECTED_REASON);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useAccountStore.getState().status).toEqual(SIGNED_IN);
  });
});
