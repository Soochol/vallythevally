import { describe, expect, test, vi } from "vitest";
import { parseConfig, parseVaultAccountId, sessionAccount } from "./config";
import { DIRECT_VAULT_COMMANDS, parseCommand } from "./protocol";
import { validAccountNo, validHtsId, VaultStore } from "./store";

describe("금고 설정", () => {
  test("직결 설정만 받고 direct가 없거나 true가 아니면 거절한다", () => {
    expect(parseConfig({ direct: true, appOrigin: "https://retrading.io" })).toEqual({ direct: true, appOrigin: "https://retrading.io" });
    expect(parseConfig({ direct: true, appOrigin: "https://retrading.io", auditUrl: "https://retrading.io/" })).toEqual({
      direct: true,
      appOrigin: "https://retrading.io",
      auditUrl: "https://retrading.io",
    });
    expect(parseConfig({ appOrigin: "https://retrading.io", gatewayUrl: "https://gw.retrading.io", rootPublicKey: "AAAA" })).toBeNull();
    expect(parseConfig({ direct: false, appOrigin: "https://retrading.io" })).toBeNull();
    expect(parseConfig({ direct: "on", appOrigin: "https://retrading.io" })).toBeNull();
    expect(parseConfig({ direct: true, appOrigin: "https://retrading.io/" })).toBeNull();
    expect(parseConfig(null)).toBeNull();
  });

  test("세션 계정을 cache no-store로 조회해 브랜드 ID로 검증하고 실패 시 null을 돌려준다", async () => {
    expect(parseVaultAccountId(" acct-1 ")).toBe("acct-1");
    expect(parseVaultAccountId("")).toBeNull();
    expect(parseVaultAccountId("   ")).toBeNull();
    expect(parseVaultAccountId(123)).toBeNull();

    const okFetch = vi.fn(async () => new Response(JSON.stringify({ account: "acct-1" }), { status: 200 }));
    expect(await sessionAccount({ appOrigin: "https://retrading.io" }, okFetch as unknown as typeof fetch)).toBe("acct-1");
    expect(okFetch).toHaveBeenCalledWith("https://retrading.io/v1/session", {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const blankFetch = vi.fn(async () => new Response(JSON.stringify({ account: "   " }), { status: 200 }));
    expect(await sessionAccount({ appOrigin: "https://retrading.io" }, blankFetch as unknown as typeof fetch)).toBeNull();
    const errFetch = vi.fn(async () => new Response(null, { status: 401 }));
    expect(await sessionAccount({ appOrigin: "https://retrading.io" }, errFetch as unknown as typeof fetch)).toBeNull();
  });
});

describe("금고 메시지", () => {
  test("직결 명령만 받고 게이트웨이 connect·lease와 키 노출 명령은 unknown으로 돌려준다", () => {
    expect([...DIRECT_VAULT_COMMANDS].sort()).toEqual(["clear_keys", "disconnect", "engine_hello", "lock", "public_ip", "shell_bridge", "status", "sync_open", "sync_seal", "view"]);
    expect(parseCommand({ type: "view", id: 10, view: "keys" })).toEqual({ type: "view", id: 10, view: "keys" });
    expect(parseCommand({ type: "view", id: 11, view: "sync" })).toEqual({ type: "view", id: 11, view: "sync" });
    expect(parseCommand({ type: "view", id: 12, view: "list" })).toEqual({ type: "view", id: 12, view: "list" });
    expect(parseCommand({ type: "view", id: 13, view: "dump" })).toEqual({ type: "unknown", id: 13 });
    expect(parseCommand({ type: "sync_seal", id: 6, version: 2 })).toEqual({ type: "sync_seal", id: 6, version: 2 });
    expect(parseCommand({ type: "sync_seal", id: 7, version: 0 })).toEqual({ type: "unknown", id: 7 });
    expect(parseCommand({ type: "sync_seal", id: 8, version: 1, password: "x" })).toEqual({ type: "sync_seal", id: 8, version: 1 });
    expect(parseCommand({ type: "sync_open", id: 9, blob: { format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600000 }, salt: "s", iv: "i", ciphertext: "c".repeat(12 * 1024 + 1) } })).toEqual({ type: "unknown", id: 9 });
    expect(parseCommand({ type: "connect", id: 20, ticket: "t" })).toEqual({ type: "unknown", id: 20 });
    expect(parseCommand({ type: "lease", id: 21, ticket: "t", expiresAt: 5, orderAllowed: true })).toEqual({ type: "unknown", id: 21 });
    expect(parseCommand({ type: "status", id: 22 })).toEqual({ type: "status", id: 22 });
    expect(parseCommand({ type: "clear_keys", id: 23 })).toEqual({ type: "clear_keys", id: 23 });
    for (const type of ["export", "keys", "tokens", "get", "read", "dump"]) expect(parseCommand({ type, id: 1 })).toEqual({ type: "unknown", id: 1 });
    expect(parseCommand({ type: "status" })).toBeNull();
    expect(parseCommand("status")).toBeNull();
  });
});

describe("금고 저장소 검증", () => {
  test("HTS ID와 계좌번호 형식을 증권사별로 검사한다", () => {
    expect(validHtsId("kis", "trader01")).toBe(true);
    expect(validHtsId("kis", "")).toBe(true);
    expect(validHtsId("kiwoom", "")).toBe(true);
    for (const [broker, value] of [["kiwoom", "trader01"], ["kis", "has space"], ["kis", "a".repeat(17)], ["kis", "한글"]] as const) expect(validHtsId(broker, value)).toBe(false);
    for (const value of ["", "12345678-01", "1234567801"]) expect(validAccountNo("kis", value)).toBe(true);
    for (const [broker, value] of [["kiwoom", "1234567801"], ["kis", "123"], ["kis", "12-34"], ["kis", "12345678901"]] as const) expect(validAccountNo(broker, value)).toBe(false);
  });

  test("열 때 옛 return·tokens 키를 지운다", async () => {
    const deleted: string[] = [];
    const wrapKey = {} as CryptoKey;
    const tx = {
      objectStore: () => ({
        get: (id: string) => {
          const req = { result: id === "wrap" ? wrapKey : undefined, onsuccess: null as (() => void) | null, onerror: null };
          queueMicrotask(() => req.onsuccess?.());
          return req as unknown as IDBRequest;
        },
        delete: (id: string) => {
          deleted.push(id);
          const req = { result: undefined, onsuccess: null as (() => void) | null, onerror: null };
          queueMicrotask(() => req.onsuccess?.());
          return req as unknown as IDBRequest;
        },
      }),
    };
    vi.stubGlobal("indexedDB", {
      open: () => {
        const req = { result: { transaction: () => tx }, onupgradeneeded: null, onsuccess: null as (() => void) | null, onerror: null };
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    });
    await VaultStore.open();
    expect(deleted).toEqual(["return", "tokens"]);
    vi.unstubAllGlobals();
  });
});
