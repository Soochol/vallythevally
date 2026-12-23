import { expect, vi } from "vitest";
import { toBase64url } from "./bytes";
import { parseVaultAccountId, type VaultAccountId, type VaultConfig } from "./config";
import { Vault } from "./main";
import { type AccountVaultStore, type DisabledKeyUpdate, keyFingerprint, type StoredKey, type VaultStore } from "./store";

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
        saveKeys: async (next: readonly StoredKey[], disabled?: DisabledKeyUpdate) => {
          own.keys = [...next];
          if (disabled?.kind === "transfer" && disabled.from !== disabled.to && own.disabled.includes(disabled.from)) {
            const updated = own.disabled.filter((id) => id !== disabled.from);
            if (!updated.includes(disabled.to)) updated.push(disabled.to);
            own.disabled = updated;
          } else if (disabled?.kind === "drop" && own.disabled.includes(disabled.id)) {
            own.disabled = own.disabled.filter((id) => id !== disabled.id);
          }
        },
        engineDisabledKeys: async () => [...own.disabled],
        setEngineKeyDisabled: async () => {
          throw new Error("unexpected setEngineKeyDisabled call from Vault");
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

export const removalConfirmation = (root: HTMLElement): HTMLElement | null => root.querySelector<HTMLElement>('ul.vault-keys [role="group"]');

export function deleteKey(root: HTMLElement, opener: "삭제" | "키 삭제" = "키 삭제"): void {
  buttonNamed(root, opener)!.click();
  buttonNamed(removalConfirmation(root)!, "키 삭제")!.click();
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let nextId = 100;

export const nextCommandId = (): number => nextId++;

export async function view(replies: ReturnType<typeof spyOnVaultReplies>, command: Record<string, unknown>): Promise<number> {
  const id = nextCommandId();
  sendToVault({ type: "view", id, ...command });
  await vi.waitFor(() => expect(replies.all().some((reply) => reply.type === "result" && reply.id === id)).toBe(true));
  return id;
}

export const recordsOf = (keys: StoredKey[], disabled: string[] = []) => new Map<string, FakeAccountRecords>([[ACCOUNT_A, { keys, disabled }]]);

export async function openVault(records: Map<string, FakeAccountRecords>, account: () => VaultAccountId | null = () => ACCOUNT_A, store: VaultStore = fakeVaultStore(records)) {
  const replies = spyOnVaultReplies();
  const root = document.createElement("div");
  const vault = new Vault(vaultConfig(), store, root, false, async () => account());
  await vault.start();
  return { root, vault, replies };
}

export async function openGatedVault(
  records: Map<string, FakeAccountRecords>,
  store: VaultStore = fakeVaultStore(records),
  initialView: Record<string, unknown> | null = { view: "keys", broker: "kiwoom" },
) {
  const replies = spyOnVaultReplies();
  const root = document.createElement("div");
  let currentAccount: VaultAccountId | null = ACCOUNT_A;
  let pending: { readonly gate: ReturnType<typeof deferred<VaultAccountId | null>>; readonly entered: ReturnType<typeof deferred<void>> } | null = null;
  const vault = new Vault(vaultConfig(), store, root, false, async () => {
    if (pending === null) return currentAccount;
    const current = pending;
    pending = null;
    current.entered.resolve();
    return current.gate.promise;
  });
  await vault.start();
  if (initialView !== null) await view(replies, initialView);
  replies.clear();
  const arm = () => {
    const next = { gate: deferred<VaultAccountId | null>(), entered: deferred<void>() };
    pending = next;
    return {
      entered: next.entered.promise,
      release: (account: VaultAccountId | null = ACCOUNT_A) => {
        currentAccount = account;
        next.gate.resolve(account);
      },
    };
  };
  return {
    root,
    replies,
    arm,
    setAccount: (account: VaultAccountId | null) => {
      currentAccount = account;
    },
  };
}

export function failingSaveStore(records: Map<string, FakeAccountRecords>, error = new DOMException("quota exceeded", "QuotaExceededError")): VaultStore {
  const base = fakeVaultStore(records);
  const forAccount = base.forAccount.bind(base);
  vi.spyOn(base, "forAccount").mockImplementation(async (account) => {
    const scoped = await forAccount(account);
    vi.spyOn(scoped, "saveKeys").mockRejectedValue(error);
    return scoped;
  });
  return base;
}

export function gatedFailingSaveStore(records: Map<string, FakeAccountRecords>) {
  const store = fakeVaultStore(records);
  const forAccount = store.forAccount.bind(store);
  const entered = deferred<void>();
  const release = deferred<void>();
  vi.spyOn(store, "forAccount").mockImplementation(async (account) => {
    const scoped = await forAccount(account);
    vi.spyOn(scoped, "saveKeys").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    return scoped;
  });
  return { store, entered: entered.promise, release: () => release.resolve() };
}

export function gatedKeysStore(records: Map<string, FakeAccountRecords>) {
  const store = fakeVaultStore(records);
  const forAccount = store.forAccount.bind(store);
  let pending: { readonly account?: VaultAccountId; readonly gate: ReturnType<typeof deferred<void>>; readonly entered: ReturnType<typeof deferred<void>> } | null = null;
  vi.spyOn(store, "forAccount").mockImplementation(async (account) => {
    const scoped = await forAccount(account);
    const readKeys = scoped.keys.bind(scoped);
    vi.spyOn(scoped, "keys").mockImplementation(async () => {
      if (pending !== null && (pending.account === undefined || pending.account === account)) {
        const current = pending;
        pending = null;
        current.entered.resolve();
        await current.gate.promise;
      }
      return readKeys();
    });
    return scoped;
  });
  const arm = (account?: VaultAccountId) => {
    const next = { account, gate: deferred<void>(), entered: deferred<void>() };
    pending = next;
    return { entered: next.entered.promise, release: () => next.gate.resolve() };
  };
  return { store, arm };
}

export function afterSaveStore(records: Map<string, FakeAccountRecords>, afterSave: () => void): VaultStore {
  const store = fakeVaultStore(records);
  const forAccount = store.forAccount.bind(store);
  vi.spyOn(store, "forAccount").mockImplementation(async (account) => {
    const scoped = await forAccount(account);
    const saveKeys = scoped.saveKeys.bind(scoped);
    vi.spyOn(scoped, "saveKeys").mockImplementation(async (next, disabled) => {
      await saveKeys(next, disabled);
      afterSave();
    });
    return scoped;
  });
  return store;
}

export function stubBroadcastChannel() {
  const previous = globalThis.BroadcastChannel;
  let channel: { onmessage: ((event: MessageEvent) => void) | null; closed: boolean } | null = null;
  const sent = vi.fn();
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    closed = false;
    constructor() {
      channel = this;
    }
    postMessage(data: unknown) {
      sent(data);
    }
    close() {
      this.closed = true;
    }
  }
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  return {
    sent,
    deliver: (data: unknown) => {
      expect(channel?.closed).toBe(false);
      expect(channel?.onmessage).toBeTypeOf("function");
      channel?.onmessage?.(new MessageEvent("message", { data }));
    },
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(globalThis, "BroadcastChannel");
      else vi.stubGlobal("BroadcastChannel", previous);
    },
  };
}

type RejectionListener = (reason: unknown) => void;

interface RejectionEmitter {
  on(event: "unhandledRejection", listener: RejectionListener): unknown;
  off(event: "unhandledRejection", listener: RejectionListener): unknown;
}

function isRejectionEmitter(value: unknown): value is RejectionEmitter {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "on") === "function" && typeof Reflect.get(value, "off") === "function";
}

export async function captureUnhandledRejections(run: () => Promise<void>): Promise<unknown[]> {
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
