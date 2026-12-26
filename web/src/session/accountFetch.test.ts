import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/accountTypes";

const { loadAccount } = vi.hoisted(() => ({ loadAccount: vi.fn<() => Promise<void>>() }));
vi.mock("./accountApi", () => ({ loadAccount }));

const SIGNED_IN: Extract<AccountStatus, { state: "signed_in" }> = {
  state: "signed_in",
  provider: "google",
  accountId: "signed-in-account",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};
const fetcher = vi.fn<typeof fetch>();
const sentHeader = () => new Headers(fetcher.mock.calls[0]![1]?.headers).get("x-vally-account");

let accountFetch: typeof fetch;
let forgetAccountRead: () => void;
let useAccountStore: typeof import("../stores/account").useAccountStore;

beforeEach(async () => {
  vi.resetModules();
  ({ accountFetch, forgetAccountRead } = await import("./accountFetch"));
  ({ useAccountStore } = await import("../stores/account"));
  vi.stubGlobal("fetch", fetcher);
  useAccountStore.setState({ status: SIGNED_IN, screenAccount: "screen-account" });
  loadAccount.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("문서 요청", () => {
  test("화면 계정을 헤더에 싣고 원래 헤더를 남긴다", async () => {
    fetcher.mockResolvedValue(Response.json({}));
    await accountFetch("/v1/documents/settings/main", { headers: { Accept: "application/json" } });
    expect(sentHeader()).toBe("screen-account");
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get("Accept")).toBe("application/json");
  });

  test("계정을 아직 읽지 못했으면 읽은 뒤에 그 계정으로 보낸다", async () => {
    useAccountStore.setState({ status: null, screenAccount: null });
    loadAccount.mockImplementationOnce(async () => useAccountStore.setState({ status: SIGNED_IN, screenAccount: SIGNED_IN.accountId }));
    fetcher.mockResolvedValue(Response.json({}));
    await accountFetch("/v1/documents/settings/main", { method: "PUT" });
    expect(sentHeader()).toBe(SIGNED_IN.accountId);
  });

  test("끝나지 않는 계정 읽기를 잊으면 다음 요청은 새로 읽고, 늦게 끝난 앞 읽기가 새 읽기를 지우지 않는다", async () => {
    useAccountStore.setState({ status: null, screenAccount: null });
    let finishOld = () => {};
    let finishNew = () => {};
    loadAccount.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    loadAccount.mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
    fetcher.mockImplementation(async () => Response.json({}));
    const first = accountFetch("/a");
    forgetAccountRead();
    const second = accountFetch("/b");
    expect(loadAccount).toHaveBeenCalledTimes(2);
    finishOld();
    await first;
    const third = accountFetch("/c");
    expect(loadAccount).toHaveBeenCalledTimes(2);
    finishNew();
    await Promise.all([second, third]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  test("계정을 읽지 못하면 문서 요청을 보내지 않는다", async () => {
    useAccountStore.setState({ status: null, screenAccount: null });
    loadAccount.mockRejectedValueOnce(new Error("offline"));
    await expect(accountFetch("/v1/documents/settings/main", { method: "PUT" })).rejects.toThrow("offline");
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("화면 계정이 없으면 헤더를 붙이지 않는다", async () => {
    useAccountStore.setState({ status: { state: "signed_out" }, screenAccount: null });
    fetcher.mockResolvedValue(Response.json({}));
    await accountFetch("/v1/documents/settings/main");
    expect(sentHeader()).toBeNull();
  });

  test("계정이 바뀌었다는 거절을 받으면 계정을 다시 읽고 응답은 그대로 돌려준다", async () => {
    fetcher.mockResolvedValue(Response.json({ code: "account_changed" }, { status: 409 }));
    const response = await accountFetch("/v1/documents/settings/main", { method: "PUT" });
    expect(loadAccount).toHaveBeenCalledOnce();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ code: "account_changed" });
  });

  test("읽는 동안 온 거절은 한 번의 읽기로 합치고, 실패하면 다음 거절이 다시 읽는다", async () => {
    let fail: (e: Error) => void = () => {};
    loadAccount.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetcher.mockImplementation(async () => Response.json({ code: "account_changed" }, { status: 409 }));
    await accountFetch("/v1/documents/settings/main");
    await accountFetch("/v1/documents/watchlists/main");
    expect(loadAccount).toHaveBeenCalledOnce();
    fail(new Error("offline"));
    await vi.waitFor(async () => {
      await accountFetch("/v1/documents/settings/main");
      expect(loadAccount).toHaveBeenCalledTimes(2);
    });
  });

  test("다른 409는 계정을 다시 읽지 않는다", async () => {
    fetcher.mockResolvedValue(Response.json({ code: "version_conflict", latest: null }, { status: 409 }));
    await accountFetch("/v1/documents/settings/main", { method: "PUT" });
    expect(loadAccount).not.toHaveBeenCalled();
  });
});
