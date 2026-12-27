// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { parseVaultAccountId, type VaultAccountId, type VaultConfig } from "./config";
import { Vault } from "./main";
import { deleteKey } from "./vaultFake.testkit";
import type { KeyChange } from "./keyChanges";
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

const changeFromScreen = (vault: Vault, account: VaultAccountId | null, change: KeyChange): Promise<boolean> =>
  (vault as unknown as { changeFromScreen(account: VaultAccountId | null, change: KeyChange): Promise<boolean> }).changeFromScreen(account, change);

const scopedStoreOf = (scoped: Pick<AccountVaultStore, "keys" | "saveKeys"> & Partial<Pick<AccountVaultStore, "clearKeys">>): VaultStore =>
  ({
    forAccount: async (account: VaultAccountId) => ({ account, clearKeys: async () => {}, ...scoped }) as unknown as AccountVaultStore,
  }) as unknown as VaultStore;

type RejectionListener = (reason: unknown) => void;

interface RejectionEmitter {
  on(event: "unhandledRejection", listener: RejectionListener): unknown;
  off(event: "unhandledRejection", listener: RejectionListener): unknown;
}

function isRejectionEmitter(value: unknown): value is RejectionEmitter {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "on") === "function" && typeof Reflect.get(value, "off") === "function";
}

async function captureUnhandledRejections(run: () => Promise<void>): Promise<unknown[]> {
  const emitter: unknown = Reflect.get(globalThis, "process");
  expect(isRejectionEmitter(emitter)).toBe(true);
  if (!isRejectionEmitter(emitter)) return [];
  const rejected: unknown[] = [];
  const onWindowRejection = (event: PromiseRejectionEvent) => {
    rejected.push(event.reason);
  };
  const onProcessRejection: RejectionListener = (reason) => {
    rejected.push(reason);
  };
  window.addEventListener("unhandledrejection", onWindowRejection);
  emitter.on("unhandledRejection", onProcessRejection);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    window.removeEventListener("unhandledrejection", onWindowRejection);
    emitter.off("unhandledRejection", onProcessRejection);
  }
  return rejected;
}

function messageType(value: unknown): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, "type") : undefined;
}

function messageId(value: unknown): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, "id") : undefined;
}

async function withActiveEngineVault(
  scoped: Pick<AccountVaultStore, "keys" | "saveKeys"> & Partial<Pick<AccountVaultStore, "clearKeys">>,
  run: (context: {
    root: HTMLDivElement;
    broadcasts: unknown[];
    workerMessages: unknown[];
    replies: () => unknown[];
  }) => Promise<void>,
): Promise<void> {
  const broadcasts: unknown[] = [];
  const workerMessages: unknown[] = [];
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    postMessage(message: unknown) {
      broadcasts.push(message);
    }
    close() {}
  }
  class FakeSharedWorker {
    readonly port = {
      onmessage: null as ((event: { readonly data: unknown }) => void) | null,
      postMessage(message: unknown) {
        workerMessages.push(message);
      },
      start() {},
    };
  }
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  vi.stubGlobal("SharedWorker", FakeSharedWorker);
  try {
    const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    const replies = () => postMessage.mock.calls.map((call) => call[0]);
    const root = document.createElement("div");
    const vault = new Vault(configOf(), scopedStoreOf(scoped), root, true, async () => ACCOUNT_A);
    await vault.start();
    window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "engine_hello", id: 1, version: ENGINE_VERSION } }));
    await vi.waitFor(() => {
      expect(workerMessages.some((message) => messageType(message) === "attach_app")).toBe(true);
    });
    workerMessages.length = 0;
    broadcasts.length = 0;
    postMessage.mockClear();
    await run({ root, broadcasts, workerMessages, replies });
  } finally {
    vi.unstubAllGlobals();
  }
}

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

    const adding = changeFromScreen(vault, ACCOUNT_A, { kind: "add", key: keyOf("K1111111", "새계좌"), replacesOnlyKey: false });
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

    await changeFromScreen(vault, null, { kind: "add", key: keyOf("K9999999", "실패키"), replacesOnlyKey: false });
    expect(forAccount).not.toHaveBeenCalled();
    expect(root.querySelector(".vault-note")?.textContent).toContain("로그인 상태");

    await changeFromScreen(vault, ACCOUNT_A, { kind: "remove", id: "K9999999" });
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

    deleteKey(root, "삭제");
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

  it("clear_keys는 clearKeys 성공 뒤 refresh가 실패해도 엔진 잠금·방송·result로 답하고 미처리 거부를 남기지 않는다", async () => {
    let keys: StoredKey[] = [keyOf("K1111111", "주계좌")];
    let failNextKeys = false;
    await withActiveEngineVault(
      {
        keys: async () => {
          if (failNextKeys) {
            failNextKeys = false;
            throw new Error("refresh read boom");
          }
          return [...keys];
        },
        saveKeys: async (next: readonly StoredKey[]) => {
          keys = [...next];
        },
        clearKeys: async () => {
          keys = [];
          failNextKeys = true;
        },
      },
      async ({ root, broadcasts, workerMessages, replies }) => {
        let reply: unknown;
        const unhandled = await captureUnhandledRejections(async () => {
          window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 44 } }));
          await vi.waitFor(() => {
            reply = replies().find((message) => messageId(message) === 44);
            expect(reply).toBeDefined();
          });
        });

        expect(reply).toEqual({ type: "result", id: 44, status: { keys: 0, brokers: [], connected: false } });
        expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(0);
        expect(replies().some((message) => messageType(message) === "failed")).toBe(false);
        expect(workerMessages).toContainEqual({ type: "lock" });
        expect(broadcasts).toEqual([
          { type: "lock" },
          { type: "changed", reason: "key_removed", account: ACCOUNT_A },
        ]);
        expect(keys).toEqual([]);
        expect(unhandled).toEqual([]);
      },
    );
  });

  it("clear_keys는 clearKeys 자체가 실패하면 storage_failed로 답하고 엔진 잠금·방송을 건너뛴다", async () => {
    let keys: StoredKey[] = [keyOf("K1111111", "주계좌")];
    await withActiveEngineVault(
      {
        keys: async () => [...keys],
        saveKeys: async (next: readonly StoredKey[]) => {
          keys = [...next];
        },
        clearKeys: async () => {
          throw new Error("idb boom");
        },
      },
      async ({ root, broadcasts, workerMessages, replies }) => {
        let reply: unknown;
        const unhandled = await captureUnhandledRejections(async () => {
          window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 45 } }));
          await vi.waitFor(() => {
            reply = replies().find((message) => messageId(message) === 45);
            expect(reply).toBeDefined();
          });
        });

        expect(reply).toEqual({ type: "failed", id: 45, code: "storage_failed", status: { keys: 1, brokers: [], connected: false } });
        expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);
        expect(replies().some((message) => messageType(message) === "result")).toBe(false);
        expect(workerMessages).not.toContainEqual({ type: "lock" });
        expect(broadcasts).toEqual([]);
        expect(keys).toEqual([keyOf("K1111111", "주계좌")]);
        expect(unhandled).toEqual([]);
      },
    );
  });

  it("clear_keys 진행 중 다른 계정으로 전환된 뒤 refresh가 실패해도 새 계정 목록을 지우지 않는다", async () => {
    const accountB = parseVaultAccountId("acct-B")!;
    let current: VaultAccountId = ACCOUNT_A;
    let failNextKeys = false;
    let onClearStarted!: () => void;
    const clearStarted = new Promise<void>((resolve) => {
      onClearStarted = resolve;
    });
    let releaseClear!: () => void;
    const byAccount = new Map<VaultAccountId, StoredKey[]>([
      [ACCOUNT_A, [keyOf("K1111111", "주계좌")]],
      [accountB, [keyOf("K2222222", "계정B키")]],
    ]);
    const store = {
      forAccount: async (account: VaultAccountId) => ({
        account,
        keys: async () => {
          if (failNextKeys) {
            failNextKeys = false;
            throw new Error("refresh read boom");
          }
          return [...(byAccount.get(account) ?? [])];
        },
        saveKeys: async (next: readonly StoredKey[]) => {
          byAccount.set(account, [...next]);
        },
        clearKeys: async () => {
          byAccount.set(account, []);
          onClearStarted();
          await new Promise<void>((resolve) => {
            releaseClear = resolve;
          });
          failNextKeys = true;
        },
      }),
    } as unknown as VaultStore;
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage() {}
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      const replies = () => postMessage.mock.calls.map((call) => call[0]);
      const root = document.createElement("div");
      const vault = new Vault(configOf(), store, root, true, async () => current);
      await vault.start();
      postMessage.mockClear();

      let reply: unknown;
      const unhandled = await captureUnhandledRejections(async () => {
        window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "clear_keys", id: 46 } }));
        await clearStarted;
        current = accountB;
        await (vault as unknown as { refresh(broadcast?: boolean): Promise<void> }).refresh(false);
        expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);
        expect(root.textContent).toContain("계정B키");
        releaseClear();
        await vi.waitFor(() => {
          reply = replies().find((message) => messageId(message) === 46);
          expect(reply).toBeDefined();
        });
      });

      expect(reply).toEqual({ type: "result", id: 46, status: { keys: 1, brokers: [], connected: false } });
      expect(byAccount.get(ACCOUNT_A)).toEqual([]);
      expect(byAccount.get(accountB)).toHaveLength(1);
      expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);
      expect(root.textContent).toContain("계정B키");
      expect(unhandled).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("브로드캐스트 refresh 중 저장소 오류가 나도 미처리 거부와 changed 응답 없이 기존 목록을 유지하고 이후 복구된다", async () => {
    let keys: StoredKey[] = [keyOf("K1111111", "주계좌")];
    let failForAccount = false;
    let failKeys = false;
    let forAccountFailures = 0;
    let keysFailures = 0;
    const store = {
      forAccount: async (account: VaultAccountId) => {
        if (failForAccount) {
          forAccountFailures += 1;
          throw new Error("broadcast forAccount boom");
        }
        return {
          account,
          keys: async () => {
            if (failKeys) {
              keysFailures += 1;
              throw new Error("broadcast keys boom");
            }
            return [...keys];
          },
        };
      },
    } as unknown as VaultStore;
    let channel: FakeChannel | null = null;
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor() {
        channel = this;
      }
      postMessage() {}
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      const replies = () => postMessage.mock.calls.map((call) => call[0]);
      const root = document.createElement("div");
      const vault = new Vault(configOf(), store, root, true, async () => ACCOUNT_A);
      await vault.start();
      expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);
      expect(root.textContent).toContain("주계좌");
      postMessage.mockClear();

      const deliverBroadcast = (data: unknown) => {
        expect(channel?.onmessage).toBeTypeOf("function");
        channel?.onmessage?.(new MessageEvent("message", { data }));
      };

      const unhandled = await captureUnhandledRejections(async () => {
        failForAccount = true;
        deliverBroadcast({ type: "account", account: ACCOUNT_A });
        await vi.waitFor(() => {
          expect(forAccountFailures).toBe(1);
        });

        failForAccount = false;
        failKeys = true;
        deliverBroadcast({ type: "changed", reason: "key_saved", account: ACCOUNT_A });
        await vi.waitFor(() => {
          expect(keysFailures).toBe(1);
        });
      });

      expect(unhandled).toEqual([]);
      expect(replies().some((message) => messageType(message) === "changed")).toBe(false);
      expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);
      expect(root.textContent).toContain("주계좌");

      failKeys = false;
      keys = [keyOf("K1111111", "주계좌"), keyOf("K2222222", "보조계좌")];
      deliverBroadcast({ type: "changed", reason: "key_saved", account: ACCOUNT_A });
      await vi.waitFor(() => {
        expect(replies()).toContainEqual({
          type: "changed",
          reason: "key_saved",
          status: { keys: 2, brokers: [], connected: false },
          elsewhere: true,
        });
      });
      expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(2);
      expect(root.textContent).toContain("주계좌");
      expect(root.textContent).toContain("보조계좌");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("초기 refresh가 실패하면 start가 unavailable과 오류 안내를 남기고 채널을 닫으며 부모 메시지에 응답하지 않는다", async () => {
    let rejectInitialKeys!: (reason: Error) => void;
    let onInitialKeysStarted!: () => void;
    const initialKeysStarted = new Promise<void>((resolve) => {
      onInitialKeysStarted = resolve;
    });
    const store = scopedStoreOf({
      keys: () => {
        onInitialKeysStarted();
        return new Promise<StoredKey[]>((_resolve, reject) => {
          rejectInitialKeys = reject;
        });
      },
      saveKeys: async () => {},
    });
    const closeChannel = vi.fn();
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage() {}
      close() {
        closeChannel();
      }
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      const replies = () => postMessage.mock.calls.map((call) => call[0]);
      const root = document.createElement("div");
      const vault = new Vault(configOf(), store, root, false, async () => ACCOUNT_A);

      const unhandled = await captureUnhandledRejections(async () => {
        const starting = vault.start();
        await initialKeysStarted;
        window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "status", id: 99 } }));
        rejectInitialKeys(new Error("initial idb boom"));
        await starting;
        window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data: { type: "status", id: 100 } }));
      });

      expect(unhandled).toEqual([]);
      expect(replies()).toContainEqual({ type: "unavailable" });
      expect(replies().some((message) => messageType(message) === "ready" || messageType(message) === "result")).toBe(false);
      expect(root.querySelector<HTMLElement>(".vault-form-wrap")?.hidden).toBe(true);
      expect(root.querySelector(".vault-note")?.textContent).toContain("키를 불러오지 못했습니다");
      expect(closeChannel).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("vault main() 시작", () => {
  it("VaultStore.open이 거부되면 오류 문구를 표시하고 unavailable을 보내며 미처리 예외가 없다", async () => {
    const root = document.createElement("main");
    root.id = "vault";
    document.body.append(root);
    const parentPostMessage = vi.fn();
    const parentWindow = { postMessage: parentPostMessage };
    const parentDescriptor = Object.getOwnPropertyDescriptor(window, "parent");
    Object.defineProperty(window, "parent", {
      configurable: true,
      get: () => parentWindow,
    });
    let onOpenErrorFired!: () => void;
    const openErrorFired = new Promise<void>((resolve) => {
      onOpenErrorFired = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(configOf()), { status: 200, headers: { "content-type": "application/json" } })),
    );
    vi.stubGlobal("indexedDB", {
      open: () => {
        const req = {
          error: new DOMException("indexedDB open failed", "SecurityError"),
          onerror: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onupgradeneeded: null as (() => void) | null,
        };
        queueMicrotask(() => {
          req.onerror?.();
          onOpenErrorFired();
        });
        return req;
      },
    });
    try {
      const unhandled = await captureUnhandledRejections(async () => {
        vi.resetModules();
        await import("./main");
        await openErrorFired;
      });

      expect(unhandled).toEqual([]);
      expect(parentPostMessage).toHaveBeenCalledTimes(1);
      expect(parentPostMessage).toHaveBeenCalledWith({ type: "unavailable" }, configOf().appOrigin);
      expect(root.textContent).toContain("금고 저장소를 열지 못했습니다");
    } finally {
      root.remove();
      if (parentDescriptor) {
        Object.defineProperty(window, "parent", parentDescriptor);
      } else {
        Reflect.deleteProperty(window, "parent");
      }
      vi.unstubAllGlobals();
    }
  });
});
