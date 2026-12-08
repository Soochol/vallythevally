// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import type { VaultConfig } from "./connect";
import { Vault } from "./main";
import type { StoredKey, VaultStore } from "./store";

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
    const store = { keys: async () => keys, saveKeys: async () => {} } as unknown as VaultStore;
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true);
    await vault.start();
    expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(1);

    keys = [keyOf("AAAA", "첫째"), keyOf("BBBB", "둘째")];
    await (vault as unknown as { refresh(): Promise<void> }).refresh();

    expect(root.querySelectorAll("ul.vault-keys li")).toHaveLength(2);
  });

  it("같은 appKey 앞 4자를 공유하는 다른 키로 바뀌면 목록 DOM을 다시 그린다", async () => {
    let keys: StoredKey[] = [keyOf("ABCD1111")];
    const store = { keys: async () => keys, saveKeys: async (next: readonly StoredKey[]) => { keys = [...next]; } } as unknown as VaultStore;
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true);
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
    const store = {
      keys: () => (booting ? Promise.resolve([]) : new Promise<StoredKey[]>((resolve) => { pending.push(resolve); })),
      saveKeys: async () => {},
    } as unknown as VaultStore;
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true);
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
    const store = {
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
    } as unknown as VaultStore;
    const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    const root = document.createElement("div");
    const vault = new Vault(configOf(), store, root, true);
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
});
