import type { TradingExecution } from "../api/generated/TradingExecution";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";

export const MAX_CACHED_DAYS_PER_ACCOUNT = 400;

const DB_NAME = "tikk-journal-history-v1";
const DB_VERSION = 1;
const STORE_NAME = "confirmed_days";

export interface CachedDayRecord {
  readonly key: string;
  readonly accountId: string;
  readonly opaqueAccountRef: string;
  readonly day: string;
  readonly executions: readonly TradingExecution[];
  readonly savedAtMs: number;
}

export interface JournalHistoryStore {
  get(accountId: string, opaqueAccountRef: string, day: string): Promise<readonly TradingExecution[] | undefined>;
  getMany(accountId: string, opaqueAccountRef: string, days: readonly string[]): Promise<ReadonlyMap<string, readonly TradingExecution[]>>;
  putConfirmed(accountId: string, opaqueAccountRef: string, day: string, today: string, executions: readonly TradingExecution[]): Promise<boolean>;
  clearAccount(accountId: string): Promise<void>;
  clearAll(): Promise<void>;
  countForAccount(accountId: string): Promise<number>;
}

export function historyCacheKey(accountId: string, opaqueAccountRef: string, day: string): string {
  return `${accountId}\u001f${opaqueAccountRef}\u001f${day}`;
}

export function isConfirmedDay(day: string, today: string): boolean {
  return day !== "" && today !== "" && day < today;
}

function recordOf(
  accountId: string,
  opaqueAccountRef: string,
  day: string,
  executions: readonly TradingExecution[],
  nowMs: number,
): CachedDayRecord {
  return {
    key: historyCacheKey(accountId, opaqueAccountRef, day),
    accountId,
    opaqueAccountRef,
    day,
    executions: [...executions],
    savedAtMs: nowMs,
  };
}

export function createMemoryHistoryStore(now: () => number = () => Date.now(), maxDays = MAX_CACHED_DAYS_PER_ACCOUNT): JournalHistoryStore {
  const rows = new Map<string, CachedDayRecord>();

  const enforceCap = (accountId: string) => {
    const owned = [...rows.values()].filter((row) => row.accountId === accountId);
    if (owned.length <= maxDays) return;
    owned.sort((a, b) => a.day.localeCompare(b.day) || a.savedAtMs - b.savedAtMs || a.key.localeCompare(b.key));
    const excess = owned.length - maxDays;
    for (let i = 0; i < excess; i += 1) rows.delete(owned[i]!.key);
  };

  return {
    async get(accountId, opaqueAccountRef, day) {
      return rows.get(historyCacheKey(accountId, opaqueAccountRef, day))?.executions;
    },
    async getMany(accountId, opaqueAccountRef, days) {
      const out = new Map<string, readonly TradingExecution[]>();
      for (const day of days) {
        const hit = rows.get(historyCacheKey(accountId, opaqueAccountRef, day));
        if (hit !== undefined) out.set(day, hit.executions);
      }
      return out;
    },
    async putConfirmed(accountId, opaqueAccountRef, day, today, executions) {
      if (!isConfirmedDay(day, today)) return false;
      const entry = recordOf(accountId, opaqueAccountRef, day, executions, now());
      rows.set(entry.key, entry);
      enforceCap(accountId);
      return true;
    },
    async clearAccount(accountId) {
      for (const [key, row] of rows.entries()) {
        if (row.accountId === accountId) rows.delete(key);
      }
    },
    async clearAll() {
      rows.clear();
    },
    async countForAccount(accountId) {
      let count = 0;
      for (const row of rows.values()) {
        if (row.accountId === accountId) count += 1;
      }
      return count;
    },
  };
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB 요청이 실패했습니다"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 트랜잭션이 실패했습니다"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 트랜잭션이 중단되었습니다"));
  });
}

export function createIndexedDbHistoryStore(
  idb: IDBFactory | undefined = globalThis.indexedDB,
  now: () => number = () => Date.now(),
  maxDays = MAX_CACHED_DAYS_PER_ACCOUNT,
): JournalHistoryStore {
  const fallback = createMemoryHistoryStore(now, maxDays);
  if (idb === undefined) return fallback;

  let opening: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (opening !== null) return opening;
    opening = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
            store.createIndex("by_account", "accountId", { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return opening;
  };

  return {
    async get(accountId, opaqueAccountRef, day) {
      const db = await openDb();
      if (db === null) return fallback.get(accountId, opaqueAccountRef, day);
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const row = (await requestPromise(tx.objectStore(STORE_NAME).get(historyCacheKey(accountId, opaqueAccountRef, day)))) as CachedDayRecord | undefined;
        return row?.executions;
      } catch {
        return fallback.get(accountId, opaqueAccountRef, day);
      }
    },
    async getMany(accountId, opaqueAccountRef, days) {
      const db = await openDb();
      if (db === null) return fallback.getMany(accountId, opaqueAccountRef, days);
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const results = await Promise.all(
          days.map(async (day) => [day, (await requestPromise(store.get(historyCacheKey(accountId, opaqueAccountRef, day)))) as CachedDayRecord | undefined] as const),
        );
        const out = new Map<string, readonly TradingExecution[]>();
        for (const [day, row] of results) {
          if (row !== undefined) out.set(day, row.executions);
        }
        return out;
      } catch {
        return fallback.getMany(accountId, opaqueAccountRef, days);
      }
    },
    async putConfirmed(accountId, opaqueAccountRef, day, today, executions) {
      if (!isConfirmedDay(day, today)) return false;
      const db = await openDb();
      if (db === null) return fallback.putConfirmed(accountId, opaqueAccountRef, day, today, executions);
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(recordOf(accountId, opaqueAccountRef, day, executions, now()));
        const owned = (await requestPromise(store.index("by_account").getAll(accountId))) as CachedDayRecord[];
        if (owned.length > maxDays) {
          owned.sort((a, b) => a.day.localeCompare(b.day) || a.savedAtMs - b.savedAtMs || a.key.localeCompare(b.key));
          const excess = owned.length - maxDays;
          for (let i = 0; i < excess; i += 1) store.delete(owned[i]!.key);
        }
        await transactionDone(tx);
        return true;
      } catch {
        return fallback.putConfirmed(accountId, opaqueAccountRef, day, today, executions);
      }
    },
    async clearAccount(accountId) {
      await fallback.clearAccount(accountId);
      const db = await openDb();
      if (db === null) return;
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const keys = (await requestPromise(store.index("by_account").getAllKeys(accountId))) as IDBValidKey[];
        for (const key of keys) store.delete(key);
        await transactionDone(tx);
      } catch {}
    },
    async clearAll() {
      await fallback.clearAll();
      const db = await openDb();
      if (db === null) return;
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        await transactionDone(tx);
      } catch {}
    },
    async countForAccount(accountId) {
      const db = await openDb();
      if (db === null) return fallback.countForAccount(accountId);
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        return await requestPromise(tx.objectStore(STORE_NAME).index("by_account").count(accountId));
      } catch {
        return fallback.countForAccount(accountId);
      }
    },
  };
}

let sharedStore: JournalHistoryStore | null = null;
let lifecycleWired = false;

function currentAccountId(): string | null {
  const status = useAccountStore.getState().status;
  return status?.state === "signed_in" && status.accountId !== "" ? status.accountId : null;
}

export function wireHistoryCacheLifecycle(store: JournalHistoryStore): () => void {
  let prevAccountId = currentAccountId();
  let prevKeyIds = new Set(useKeyPresenceStore.getState().listings.map((item) => item.id));
  let prevAccounts = new Set(
    useKeyPresenceStore
      .getState()
      .keys.map((item) => item.account)
      .filter((value): value is string => value !== null),
  );

  const unsubAccount = useAccountStore.subscribe((state) => {
    const nextId = state.status?.state === "signed_in" && state.status.accountId !== "" ? state.status.accountId : null;
    if (prevAccountId !== null && prevAccountId !== nextId) {
      void store.clearAccount(prevAccountId);
    }
    prevAccountId = nextId;
  });

  const unsubKeys = useKeyPresenceStore.subscribe((state) => {
    const nextKeyIds = new Set(state.listings.map((item) => item.id));
    const nextAccounts = new Set(state.keys.map((item) => item.account).filter((value): value is string => value !== null));
    const removedKey = [...prevKeyIds].some((id) => !nextKeyIds.has(id));
    const removedAccount = [...prevAccounts].some((acc) => !nextAccounts.has(acc));
    prevKeyIds = nextKeyIds;
    prevAccounts = nextAccounts;
    if ((removedKey || removedAccount) && prevAccountId !== null) {
      void store.clearAccount(prevAccountId);
    }
  });

  return () => {
    unsubAccount();
    unsubKeys();
  };
}

export function journalHistoryCache(): JournalHistoryStore {
  if (sharedStore === null) sharedStore = createIndexedDbHistoryStore();
  if (!lifecycleWired) {
    lifecycleWired = true;
    wireHistoryCacheLifecycle(sharedStore);
  }
  return sharedStore;
}

export function clearJournalHistoryAccount(accountId: string): Promise<void> {
  return journalHistoryCache().clearAccount(accountId);
}
