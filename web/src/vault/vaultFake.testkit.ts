import { vi } from "vitest";
import { toBase64url } from "./bytes";
import { parseVaultAccountId, type VaultAccountId, type VaultConfig } from "./config";
import { type AccountVaultStore, keyFingerprint, type StoredKey, type VaultStore } from "./store";

export const ACCOUNT_A = parseVaultAccountId("acct-A")!;
export const ACCOUNT_B = parseVaultAccountId("acct-B")!;

export const vaultConfig = (): VaultConfig => ({ direct: true, appOrigin: window.location.origin });

export const keyOf = (appKey: string, label = "주계좌", extra: Partial<StoredKey> = {}): StoredKey => ({
  broker: "kiwoom",
  label,
  appKey,
  appSecret: `secret-${appKey}`,
  ...extra,
});

export const idOf = async (key: Pick<StoredKey, "broker" | "appKey">): Promise<string> => toBase64url(await keyFingerprint(key));

export interface FakeAccountRecords {
  keys: StoredKey[];
  disabled: string[];
}

export function fakeVaultStore(records: Map<string, FakeAccountRecords>): VaultStore {
  const recordsOf = (account: VaultAccountId): FakeAccountRecords => {
    const existing = records.get(account);
    if (existing) return existing;
    const created = { keys: [], disabled: [] };
    records.set(account, created);
    return created;
  };
  return {
    forAccount: async (account: VaultAccountId) => {
      const own = recordsOf(account);
      return {
        account,
        keys: async () => [...own.keys],
        saveKeys: async (next: readonly StoredKey[]) => {
          own.keys = [...next];
        },
        engineDisabledKeys: async () => [...own.disabled],
        saveEngineDisabledKeys: async (next: readonly string[]) => {
          own.disabled = [...next];
        },
        clearKeys: async () => {
          own.keys = [];
          own.disabled = [];
        },
      } as unknown as AccountVaultStore;
    },
  } as unknown as VaultStore;
}

export function sendToVault(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { origin: window.location.origin, source: window.parent, data }));
}

export function spyOnVaultReplies() {
  const postMessage = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  return {
    all: () => postMessage.mock.calls.map((call) => call[0] as { type: string; id?: number }),
    ofType: (type: string) => postMessage.mock.calls.map((call) => call[0] as Record<string, unknown>).filter((reply) => reply.type === type),
    clear: () => postMessage.mockClear(),
  };
}

export function submitForm(root: HTMLElement, values: Record<string, string>): void {
  const form = root.querySelector("form.vault-form") as HTMLFormElement;
  for (const [name, value] of Object.entries(values)) (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value;
  form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
}

export const buttonNamed = (root: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll("button")].find((button) => button.textContent === name && !button.closest("[hidden]"));
