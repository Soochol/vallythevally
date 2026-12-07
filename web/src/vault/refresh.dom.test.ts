// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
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

describe("Vault.refresh 직렬화와 listSignature", () => {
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

  it("겹친 refresh 호출에서 먼저 시작한 느린 응답이 나중의 최신 상태를 덮어쓰지 못한다", async () => {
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

    const slow = runner.refresh();
    const fast = runner.refresh();
    for (let i = 0; i < 6 && pending.length === 0; i += 1) await Promise.resolve();

    if (pending.length === 2) {
      pending[1]!([keyOf("NEW10001", "최신키")]);
      await fast;
      pending[0]!([keyOf("OLD10001", "이전키")]);
      await slow;
    } else {
      pending[0]!([keyOf("OLD10001", "이전키")]);
      for (let i = 0; i < 6 && pending.length < 2; i += 1) await Promise.resolve();
      pending[1]!([keyOf("NEW10001", "최신키")]);
      await Promise.all([slow, fast]);
    }

    expect(root.querySelector("ul.vault-keys")?.textContent).toContain("최신키");
    expect(root.querySelector("ul.vault-keys")?.textContent).not.toContain("이전키");
  });
});
