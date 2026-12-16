import type { PersistedAccumulateState } from "../accumulate-engine/persistedState";
import { buffer, concat, utf8 } from "./bytes";
import { takesKeyField } from "./brokerKeys";
import type { VaultAccountId } from "./config";
import type { VaultBroker } from "./protocol";

const DB_NAME = "tikk-vault";
const STORE = "vault";
const BROKER_KEY_CONTEXT = utf8("tikk-broker-key-v1\0");
const BROKER_WIRE: Record<VaultBroker, number> = { kiwoom: 1, kis: 2 };
const ACCOUNT_NO_MAX = 20;
const SCOPED_RECORD_IDS = ["keys", "engineDisabledKeys", "accumulateState"] as const;

type ScopedRecordId = (typeof SCOPED_RECORD_IDS)[number];

export interface StoredKey {
  readonly broker: VaultBroker;
  readonly label: string;
  readonly appKey: string;
  readonly appSecret: string;
  readonly htsId?: string;
  readonly accountNo?: string;
}

export const HTS_ID_MAX = 16;

export function validHtsId(broker: VaultBroker, htsId: string): boolean {
  return htsId === "" || (takesKeyField(broker, "hts_id") && htsId.length <= HTS_ID_MAX && /^[A-Za-z0-9]+$/.test(htsId));
}

export function validAccountNo(broker: VaultBroker, accountNo: string): boolean {
  return accountNo === "" || (takesKeyField(broker, "account_no") && accountNo.length <= ACCOUNT_NO_MAX && /^[0-9-]+$/.test(accountNo) && accountNo.replace(/-/g, "").length === 10);
}

interface Sealed {
  readonly iv: Uint8Array;
  readonly data: Uint8Array;
}

interface AccountScopedRecord<T> {
  readonly kind: "account_scoped";
  readonly version: 1;
  readonly accounts: Record<string, T>;
}

function isAccountScopedRecord<T>(value: unknown): value is AccountScopedRecord<T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.kind !== "account_scoped" || record.version !== 1) return false;
  const accounts = record.accounts;
  return typeof accounts === "object" && accounts !== null && !Array.isArray(accounts);
}

let writeLockQueue: Promise<void> = Promise.resolve();

function withStoreLock<T>(run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request("tikk-vault-write", run);
  }
  const next = writeLockQueue.then(run, run);
  writeLockQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function finishTransaction(tx: IDBTransaction, writes: Promise<unknown>[]): Promise<void> {
  const txDone = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("indexeddb transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("indexeddb transaction aborted"));
  });
  return Promise.all([Promise.all(writes), txDone]).then(() => undefined);
}

function cloneAccounts<T>(source: Record<string, T>): Record<string, T> {
  const copy = Object.create(null) as Record<string, T>;
  for (const [key, value] of Object.entries(source)) {
    copy[key] = value;
  }
  return copy;
}

function hasOwnAccount<T>(accounts: Record<string, T>, account: VaultAccountId): boolean {
  return Object.prototype.hasOwnProperty.call(accounts, account);
}

export async function keyFingerprint(key: Pick<StoredKey, "broker" | "appKey">): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(concat(BROKER_KEY_CONTEXT, Uint8Array.of(BROKER_WIRE[key.broker]), utf8(key.appKey)))));
}

export class AccountVaultStore {
  constructor(
    readonly account: VaultAccountId,
    private readonly readRaw: (id: ScopedRecordId) => Promise<unknown | undefined>,
    private readonly writeScoped: <T>(id: ScopedRecordId, account: VaultAccountId, value: T) => Promise<void>,
    private readonly clearScopedKeys: (account: VaultAccountId) => Promise<void>,
    private readonly removeKey: (id: string) => Promise<void>,
  ) {}

  private async loadScoped<T>(id: ScopedRecordId, fallback: T): Promise<T> {
    const record = await this.readRaw(id);
    if (record === undefined || !isAccountScopedRecord<T>(record)) return fallback;
    return hasOwnAccount(record.accounts, this.account) ? record.accounts[this.account]! : fallback;
  }

  keys(): Promise<StoredKey[]> {
    return this.loadScoped<StoredKey[]>("keys", []);
  }

  saveKeys(keys: readonly StoredKey[]): Promise<void> {
    return this.writeScoped("keys", this.account, keys);
  }

  engineDisabledKeys(): Promise<string[]> {
    return this.loadScoped<string[]>("engineDisabledKeys", []);
  }

  saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void> {
    return this.writeScoped("engineDisabledKeys", this.account, fingerprints);
  }

  clearKeys(): Promise<void> {
    return this.clearScopedKeys(this.account);
  }

  accumulateState(): Promise<unknown | null> {
    return this.loadScoped<unknown | null>("accumulateState", null);
  }

  saveAccumulateState(state: PersistedAccumulateState): Promise<void> {
    return this.writeScoped("accumulateState", this.account, state);
  }

  dropOrderJournal(): Promise<void> {
    return this.removeKey("orderJournal");
  }

  dropOrderSwitch(): Promise<void> {
    return this.removeKey("engineOrderSwitch");
  }
}

export class VaultStore {
  private legacyChecked = false;

  private constructor(
    private readonly db: IDBDatabase,
    private readonly wrap: CryptoKey,
  ) {}

  static async open(): Promise<VaultStore> {
    const init = async (): Promise<VaultStore> => {
      const opening = indexedDB.open(DB_NAME, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      const db = await request(opening);
      const read = <T>(id: string) => request(db.transaction(STORE, "readonly").objectStore(STORE).get(id)) as Promise<T | undefined>;
      const write = (id: string, value: unknown) => request(db.transaction(STORE, "readwrite").objectStore(STORE).put(value, id));
      const remove = (id: string) => request(db.transaction(STORE, "readwrite").objectStore(STORE).delete(id));
      let wrap = await read<CryptoKey>("wrap");
      if (!wrap) {
        wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await write("wrap", wrap);
      }
      await remove("return");
      await remove("tokens");
      return new VaultStore(db, wrap);
    };
    return typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request("tikk-vault-init", init) : init();
  }

  async forAccount(account: VaultAccountId): Promise<AccountVaultStore> {
    if (!this.legacyChecked) {
      await withStoreLock(async () => {
        if (this.legacyChecked) return;
        const sealedEntries = await this.readSealedMany(SCOPED_RECORD_IDS);
        const migrated: { readonly id: ScopedRecordId; readonly sealed: Sealed }[] = [];
        for (const id of SCOPED_RECORD_IDS) {
          const sealed = sealedEntries.get(id);
          if (sealed === undefined) continue;
          const parsed = await this.unseal(sealed);
          if (isAccountScopedRecord(parsed)) continue;
          const accounts = cloneAccounts<unknown>({});
          accounts[account] = parsed;
          const wrapped: AccountScopedRecord<unknown> = { kind: "account_scoped", version: 1, accounts };
          migrated.push({ id, sealed: await this.seal(wrapped) });
        }
        if (migrated.length > 0) {
          await this.writeSealedBatch(migrated);
        }
        this.legacyChecked = true;
      });
    }
    return new AccountVaultStore(
      account,
      (id) => this.loadRaw(id),
      (id, targetAccount, value) => this.saveScoped(id, targetAccount, value),
      (targetAccount) => this.clearAccountKeys(targetAccount),
      (id) => this.removeRaw(id),
    );
  }

  private async unseal(sealed: Sealed): Promise<unknown> {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(sealed.iv) }, this.wrap, buffer(sealed.data)));
    const value: unknown = JSON.parse(new TextDecoder().decode(plain));
    plain.fill(0);
    return value;
  }

  private async seal(value: unknown): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = utf8(JSON.stringify(value));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv) }, this.wrap, buffer(plain)));
    plain.fill(0);
    return { iv, data };
  }

  private async readSealedMany(ids: readonly ScopedRecordId[]): Promise<Map<ScopedRecordId, Sealed>> {
    const store = this.db.transaction(STORE, "readonly").objectStore(STORE);
    const values = await Promise.all(ids.map((id) => request(store.get(id)) as Promise<Sealed | undefined>));
    const entries = new Map<ScopedRecordId, Sealed>();
    ids.forEach((id, index) => {
      const sealed = values[index];
      if (sealed !== undefined) entries.set(id, sealed);
    });
    return entries;
  }

  private async writeSealedBatch(entries: readonly { readonly id: ScopedRecordId; readonly sealed: Sealed }[]): Promise<void> {
    const tx = this.db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const writes = entries.map((entry) => request(store.put(entry.sealed, entry.id)));
    await finishTransaction(tx, writes);
  }

  private async loadRaw(id: ScopedRecordId): Promise<unknown | undefined> {
    const sealed = (await request(this.db.transaction(STORE, "readonly").objectStore(STORE).get(id))) as Sealed | undefined;
    if (!sealed) return undefined;
    return this.unseal(sealed);
  }

  private saveScoped<T>(id: ScopedRecordId, account: VaultAccountId, value: T): Promise<void> {
    return withStoreLock(async () => {
      const current = await this.loadRaw(id);
      const accounts = isAccountScopedRecord<T>(current) ? cloneAccounts(current.accounts) : cloneAccounts<T>({});
      accounts[account] = value;
      const wrapped: AccountScopedRecord<T> = { kind: "account_scoped", version: 1, accounts };
      const sealed = await this.seal(wrapped);
      await this.writeSealedBatch([{ id, sealed }]);
    });
  }

  private clearAccountKeys(account: VaultAccountId): Promise<void> {
    return withStoreLock(async () => {
      const keyRecordIds: readonly ScopedRecordId[] = ["keys", "engineDisabledKeys"];
      const sealedEntries = await this.readSealedMany(keyRecordIds);
      const updated: { readonly id: ScopedRecordId; readonly sealed: Sealed }[] = [];
      for (const id of keyRecordIds) {
        const sealed = sealedEntries.get(id);
        if (sealed === undefined) continue;
        const parsed = await this.unseal(sealed);
        if (!isAccountScopedRecord<unknown>(parsed) || !hasOwnAccount(parsed.accounts, account)) continue;
        const accounts = cloneAccounts(parsed.accounts);
        delete accounts[account];
        const wrapped: AccountScopedRecord<unknown> = { kind: "account_scoped", version: 1, accounts };
        updated.push({ id, sealed: await this.seal(wrapped) });
      }
      if (updated.length > 0) {
        await this.writeSealedBatch(updated);
      }
    });
  }

  private async removeRaw(id: string): Promise<void> {
    await request(this.db.transaction(STORE, "readwrite").objectStore(STORE).delete(id));
  }
}
