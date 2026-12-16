// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { parseVaultAccountId, type VaultAccountId, type VaultConfig } from "./config";
import { Vault } from "./main";
import { ENGINE_VERSION } from "./protocol";
import type { AccountVaultStore, StoredKey, VaultStore } from "./store";

const ACCOUNT_A = parseVaultAccountId("acct-A")!;

const configOf = (): VaultConfig => ({
  direct: true,
  appOrigin: window.location.origin,
});

const keyOf = (appKey: string, label = "주계좌"): StoredKey => ({
  broker: "kiwoom",
  label,
  appKey,
  appSecret: `secret-${appKey}`,
});

const scopedStoreOf = (scoped: Pick<AccountVaultStore, "keys" | "saveKeys"> & Partial<Pick<AccountVaultStore, "clearKeys">>): VaultStore =>
  ({
    forAccount: async (account: VaultAccountId) => ({ account, clearKeys: async () => {}, ...scoped }) as unknown as AccountVaultStore,
  }) as unknown as VaultStore;

installDomShims();
resetDomAfterEach();

const vaultListeners: Parameters<typeof window.addEventListener>[] = [];

beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((...listener: Parameters<typeof window.addEventListener>) => {
    vaultListeners.push(listener);
    add(...listener);
  });
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  for (const [type, listener] of vaultListeners.splice(0)) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
});

describe("Vault.refresh 직렬화와 listSignature", () => {
  it("이름과 앱키에 구분자 문자가 있어도 다른 키 목록은 다시 그린다", async () => {
    let keys: StoredKey[] = [keyOf("AAAA\nkiwoom\0둘째\0BBBB", "첫째")];
    const store = scopedStoreOf({ keys: async () => keys, saveKeys: async () => {} });
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
    await vault.start();
    expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);

    keys = [keyOf("AAAA", "첫째"), keyOf("BBBB", "둘째")];
    await (vault as unknown as { refresh(): Promise<void> }).refresh();

    expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(2);
  });

  it("같은 appKey 앞 4자를 공유하는 다른 키로 바뀌면 목록 DOM을 다시 그린다", async () => {
    let keys: StoredKey[] = [keyOf("ABCD1111")];
    const store = scopedStoreOf({ keys: async () => keys, saveKeys: async (next: readonly StoredKey[]) => { keys = [...next]; } });
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
    await vault.start();

    const firstRow = root.querySelector("ul.vault-keys li") as HTMLLIElement;
    expect(firstRow).toBeTruthy();
    firstRow.dataset.stale = "yes";

    keys = [keyOf("ABCD2222")];
    await (vault as unknown as { refresh(): Promise<void> }).refresh();

    const updatedRow = root.querySelector("ul.vault-keys li") as HTMLLIElement;
    expect(updatedRow.dataset.stale).toBeUndefined();
  });

  it("직렬화된 refresh에서 앞 호출이 뒤 호출 때문에 DOM·상태 갱신을 건너뛰지 않고 최신 상태로 이어진다", async () => {
    const pending: Array<(value: StoredKey[]) => void> = [];
    let booting = true;
    const store = scopedStoreOf({
      keys: () => (booting ? Promise.resolve([]) : new Promise<StoredKey[]>((resolve) => { pending.push(resolve); })),
      saveKeys: async () => {},
    });
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
    await vault.start();
    booting = false;
    const runner = vault as unknown as { refresh(): Promise<void> };

    const first = runner.refresh();
    const second = runner.refresh();
    for (let i = 0; i < 6 && pending.length === 0; i += 1) await Promise.resolve();
    expect(pending).toHaveLength(1);

    pending[0]!([keyOf("OLD10001", "이전키")]);
    await first;

    const list = root.querySelector("ul.vault-keys") as HTMLUListElement;
    expect(list.hidden).toBe(false);
    expect(list.textContent).toContain("이전키");

    for (let i = 0; i < 6 && pending.length < 2; i += 1) await Promise.resolve();
    expect(pending).toHaveLength(2);
    pending[1]!([keyOf("NEW10001", "최신키")]);
    await second;

    expect(list.hidden).toBe(false);
    expect(list.textContent).toContain("최신키");
    expect(list.textContent).not.toContain("이전키");
  });

  it("add 중 후속 refresh가 큐에 쌓여도 완료 시 부모에게 최신 keys 개수와 보이는 목록을 보낸다", async () => {
    let saved: StoredKey[] = [];
    let holdNextKeys = false;
    let releaseRefreshKeys!: (value: StoredKey[]) => void;
    let onRefreshKeysStarted!: () => void;
    const refreshKeysStarted = new Promise<void>((resolve) => {
      onRefreshKeysStarted = resolve;
    });
    const store = scopedStoreOf({
      keys: () => {
        if (holdNextKeys) {
          holdNextKeys = false;
          onRefreshKeysStarted();
          return new Promise<StoredKey[]>((resolve) => {
            releaseRefreshKeys = resolve;
          });
        }
        return Promise.resolve([...saved]);
      },
      saveKeys: async (next: readonly StoredKey[]) => {
        saved = [...next];
        holdNextKeys = true;
      },
    });
    const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
    await vault.start();

    const adding = (vault as unknown as { add(key: StoredKey): Promise<void> }).add(keyOf("K1111111", "새계좌"));
    await refreshKeysStarted;

    const second = (vault as unknown as { refresh(): Promise<void> }).refresh();
    releaseRefreshKeys([...saved]);
    await adding;
    await second;

    const changedCalls = postMessage.mock.calls
      .map((call) => call[0] as { type?: string; reason?: string; status?: { keys?: number } })
      .filter((msg) => msg.type === "changed" && msg.reason === "key_saved");
    expect(changedCalls).toEqual([{ type: "changed", reason: "key_saved", status: { keys: 1, brokers: [], connected: false } }]);
    const list = root.querySelector("ul.vault-keys") as HTMLUListElement;
    expect(list.hidden).toBe(false);
    expect(list.textContent).toContain("새계좌");
  });

  it("세션 조회가 실패하면 forAccount를 부르지 않고 키 0개·저장/삭제 거부·session_unavailable로 답한다", async () => {
    const forAccount = vi.fn();
    const store = { forAccount } as unknown as VaultStore;
    const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, false, async () => null);
    await vault.start();

    expect(forAccount).not.toHaveBeenCalled();
    expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0);
    expect(postMessage).toHaveBeenCalledWith(
      { type: "ready", status: { keys: 0, brokers: [], connected: false } },
      window.location.origin,
      undefined,
    );

    await (vault as unknown as { add(key: StoredKey): Promise<void> }).add(keyOf("K9999999", "실패키"));
    expect(forAccount).not.toHaveBeenCalled();
    expect(root.querySelector(".vault-note")?.textContent).toContain("로그인 상태");

    await (vault as unknown as { remove(account: string, broker: string, appKey: string): Promise<void> }).remove("acct-1", "kiwoom", "K9999999");
    expect(forAccount).not.toHaveBeenCalled();
    expect(root.querySelector(".vault-note")?.textContent).toContain("로그인 상태");

    window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "engine_hello", id: 1, version: ENGINE_VERSION } }));
    window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "sync_seal", id: 2, version: 1 } }));
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(forAccount).not.toHaveBeenCalled();
    const replies = postMessage.mock.calls.map((call) => call[0]);
    expect(replies).toContainEqual({ type: "engine_unavailable", reason: "session_unavailable" });
    expect(replies).toContainEqual({ type: "failed", id: 2, code: "not_signed_in", status: { keys: 0, brokers: [], connected: false } });
  });

  it("목록을 그린 뒤 로그인 계정이 바뀌어 refresh가 대기 중이어도 구 DOM 삭제 버튼은 새 계정의 키를 지우지 않는다", async () => {
    const accountA = parseVaultAccountId("acct-a")!;
    const accountB = parseVaultAccountId("acct-b")!;
    let current = accountA;
    let releaseForAccountB: (() => void) | null = null;
    const byAccount = new Map<string, StoredKey[]>([
      [accountA, [keyOf("AAAA1111", "계정A키")]],
      [accountB, [keyOf("BBBB2222", "계정B키")]],
    ]);
    const store = {
      forAccount: async (account: string) => {
        if (account === accountB && releaseForAccountB === null) {
          await new Promise<void>((resolve) => {
            releaseForAccountB = resolve;
          });
        }
        return {
          account,
          keys: async () => [...(byAccount.get(account) ?? [])],
          saveKeys: async (next: readonly StoredKey[]) => {
            byAccount.set(account, [...next]);
          },
        };
      },
    } as unknown as VaultStore;
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true, async () => current);
    await vault.start();
    expect(root.textContent).toContain("계정A키");

    current = accountB;
    const pendingRefresh = (vault as unknown as { refresh(broadcast?: boolean): Promise<void> }).refresh(false);
    for (let i = 0; i < 6 && releaseForAccountB === null; i += 1) await Promise.resolve();

    const staleDelete = root.querySelector("ul.vault-keys button") as HTMLButtonElement;
    staleDelete.click();
    releaseForAccountB!();
    await pendingRefresh;
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(byAccount.get(accountA)).toHaveLength(1);
    expect(byAccount.get(accountB)).toHaveLength(1);
    expect(root.textContent).toContain("계정B키");
    expect(root.textContent).not.toContain("계정A키");
  });

  it("clear_keys는 현재 계정 키를 지우고 key_removed·lock 방송과 keys 0 result로 답한다", async () => {
    let keys: StoredKey[] = [keyOf("K1111111", "주계좌")];
    const broadcasts: unknown[] = [];
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(message: unknown) {
        broadcasts.push(message);
      }
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      const store = scopedStoreOf({
        keys: async () => [...keys],
        saveKeys: async (next: readonly StoredKey[]) => {
          keys = [...next];
        },
        clearKeys: async () => {
          keys = [];
        },
      });
      const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      const root = document.createElement("div");
      const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
      await vault.start();
      broadcasts.length = 0;
      postMessage.mockClear();

      window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 41 } }));
      await vi.waitFor(() => {
        expect(postMessage).toHaveBeenCalledWith(
          { type: "result", id: 41, status: { keys: 0, brokers: [], connected: false } },
          window.location.origin,
          undefined,
        );
      });

      expect(keys).toEqual([]);
      expect(broadcasts).toContainEqual({ type: "changed", reason: "key_removed", account: ACCOUNT_A });
      expect(broadcasts).toContainEqual({ type: "lock" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clear_keys는 세션 미확인 시 not_signed_in, 저장소 오류 시 storage_failed로 답한다", async () => {
    const clearKeys = vi.fn(async () => {
      throw new Error("idb boom");
    });
    const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    const signedOutRoot = document.createElement("div");
    const signedOutVault = new Vault(configOf(), scopedStoreOf({ keys: async () => [keyOf("K1")], saveKeys: async () => {}, clearKeys }), signedOutRoot, true, async () => null);
    await signedOutVault.start();
    postMessage.mockClear();

    window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 42 } }));
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        { type: "failed", id: 42, code: "not_signed_in", status: { keys: 0, brokers: [], connected: false } },
        window.location.origin,
        undefined,
      );
    });
    expect(clearKeys).not.toHaveBeenCalled();

    const failingRoot = document.createElement("div");
    const failingVault = new Vault(configOf(), scopedStoreOf({ keys: async () => [keyOf("K2")], saveKeys: async () => {}, clearKeys }), failingRoot, true, async () => ACCOUNT_A);
    await failingVault.start();
    postMessage.mockClear();

    window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 43 } }));
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        { type: "failed", id: 43, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } },
        window.location.origin,
        undefined,
      );
    });
    expect(clearKeys).toHaveBeenCalledTimes(1);
  });
});
