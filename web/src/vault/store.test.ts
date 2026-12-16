import { afterEach, describe, expect, test, vi } from "vitest";
import type { PersistedAccumulateState } from "../accumulate-engine/persistedState";
import { buffer, utf8 } from "./bytes";
import { parseVaultAccountId } from "./config";
import { type StoredKey, VaultStore } from "./store";

const ACCOUNT_A = parseVaultAccountId("acct-A")!;
const ACCOUNT_B = parseVaultAccountId("acct-B")!;

const KEY_A: StoredKey = {
  broker: "kiwoom",
  label: "계정 A 주계좌",
  appKey: "SYNTH-APPKEY-SHARED",
  appSecret: "SYNTH-SECRET-A",
};

const KEY_B_SAME_APPKEY: StoredKey = {
  broker: "kiwoom",
  label: "계정 B 주계좌",
  appKey: "SYNTH-APPKEY-SHARED",
  appSecret: "SYNTH-SECRET-B",
};

const KEY_B_SECOND: StoredKey = {
  broker: "kis",
  label: "계정 B 한투",
  appKey: "SYNTH-APPKEY-KIS-B",
  appSecret: "SYNTH-SECRET-KIS-B",
  accountNo: "12345678-01",
};

const STATE_A: PersistedAccumulateState = {
  version: 1,
  settings: { paused: true, dailyLimitWon: 500_000 },
  tradingDay: "20270118",
  todayLiveSpentWon: 142_000,
  pendingOrders: [],
  unresolvedOrders: [],
  pendingRecords: [],
};

const STATE_B: PersistedAccumulateState = {
  version: 1,
  settings: { paused: false, dailyLimitWon: 1_000_000 },
  tradingDay: "20270119",
  todayLiveSpentWon: 50_000,
  pendingOrders: [],
  unresolvedOrders: [],
  pendingRecords: [],
};

interface FakeIdbHarness {
  readonly records: Map<string, unknown>;
  readonly readwriteTxCount: () => number;
  readonly seedLegacy: (id: string, value: unknown) => Promise<void>;
}

function installFakeIndexedDb(): FakeIdbHarness {
  const records = new Map<string, unknown>();
  let createdStore = false;
  let rwCount = 0;

  const makeRequest = <T>(run: () => T): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.();
      } catch (error) {
        req.error = error as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const db = {
    createObjectStore: () => {
      createdStore = true;
      return {};
    },
    transaction: (_name: string, mode: IDBTransactionMode = "readonly") => {
      if (mode === "readwrite") rwCount += 1;
      let pending = 0;
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          get: (id: string) => track(() => records.get(id)),
          put: (value: unknown, id: string) =>
            track(() => {
              records.set(id, value);
              return id;
            }),
          delete: (id: string) =>
            track(() => {
              records.delete(id);
              return undefined;
            }),
        }),
      };
      const track = <T>(run: () => T): IDBRequest<T> => {
        pending += 1;
        const req = makeRequest(run);
        queueMicrotask(() => {
          pending -= 1;
          if (pending === 0) {
            queueMicrotask(() => tx.oncomplete?.());
          }
        });
        return req;
      };
      return tx as unknown as IDBTransaction;
    },
  };

  vi.stubGlobal("indexedDB", {
    open: () => {
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      queueMicrotask(() => {
        if (!createdStore) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  });

  const seedLegacy = async (id: string, value: unknown): Promise<void> => {
    let wrap = records.get("wrap") as CryptoKey | undefined;
    if (!wrap) {
      wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      records.set("wrap", wrap);
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = utf8(JSON.stringify(value));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv) }, wrap, buffer(plain)));
    records.set(id, { iv, data });
  };

  return {
    records,
    readwriteTxCount: () => rwCount,
    seedLegacy,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("계정별 금고 저장소 격리와 마이그레이션", () => {
  test("계정 A와 계정 B의 키·동일 appKey·삭제가 서로 간섭하지 않는다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    expect(await storeA.keys()).toEqual([]);
    expect(await storeB.keys()).toEqual([]);
    expect([...idb.records.keys()].sort()).toEqual(["wrap"]);

    await storeA.saveKeys([KEY_A]);
    await storeB.saveKeys([KEY_B_SAME_APPKEY, KEY_B_SECOND]);

    expect(await storeA.keys()).toEqual([KEY_A]);
    expect(await storeB.keys()).toEqual([KEY_B_SAME_APPKEY, KEY_B_SECOND]);

    await storeB.saveKeys([]);
    expect(await storeB.keys()).toEqual([]);
    expect(await storeA.keys()).toEqual([KEY_A]);
  });

  test("계정별 engineDisabledKeys와 accumulateState가 격리된다", async () => {
    installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveEngineDisabledKeys(["fp-a-1"]);
    await storeB.saveEngineDisabledKeys(["fp-b-1", "fp-b-2"]);
    await storeA.saveAccumulateState(STATE_A);
    await storeB.saveAccumulateState(STATE_B);

    expect(await storeA.engineDisabledKeys()).toEqual(["fp-a-1"]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b-1", "fp-b-2"]);
    expect(await storeA.accumulateState()).toEqual(STATE_A);
    expect(await storeB.accumulateState()).toEqual(STATE_B);
  });

  test("옛 비격리 레코드가 있으면 첫 로그인 계정에 단일 트랜잭션으로 옮기고 두 번째 계정은 비어 있다", async () => {
    const idb = installFakeIndexedDb();
    await idb.seedLegacy("keys", [KEY_A]);
    await idb.seedLegacy("engineDisabledKeys", ["fp-legacy"]);
    await idb.seedLegacy("accumulateState", STATE_A);

    const store = await VaultStore.open();
    const rwBefore = idb.readwriteTxCount();
    const storeA = await store.forAccount(ACCOUNT_A);
    const rwAfter = idb.readwriteTxCount();
    expect(rwAfter - rwBefore).toBe(1);

    expect(await storeA.keys()).toEqual([KEY_A]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-legacy"]);
    expect(await storeA.accumulateState()).toEqual(STATE_A);

    const storeB = await store.forAccount(ACCOUNT_B);
    expect(await storeB.keys()).toEqual([]);
    expect(await storeB.engineDisabledKeys()).toEqual([]);
    expect(await storeB.accumulateState()).toBeNull();
  });

  test("마이그레이션은 원래 존재하던 레코드만 변환하고 없던 레코드는 만들지 않는다", async () => {
    const idb = installFakeIndexedDb();
    await idb.seedLegacy("keys", [KEY_A]);

    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);

    expect(await storeA.keys()).toEqual([KEY_A]);
    expect([...idb.records.keys()].sort()).toEqual(["keys", "wrap"]);
  });

  test("서로 다른 계정의 동시 저장이 직렬화되어 어느 한쪽도 유실되지 않는다", async () => {
    installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await Promise.all([
      storeA.saveKeys([KEY_A]),
      storeB.saveKeys([KEY_B_SECOND]),
      storeA.saveEngineDisabledKeys(["fp-a"]),
      storeB.saveEngineDisabledKeys(["fp-b"]),
    ]);

    expect(await storeA.keys()).toEqual([KEY_A]);
    expect(await storeB.keys()).toEqual([KEY_B_SECOND]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-a"]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b"]);
  });

  test("clearKeys는 대상 계정의 keys와 engineDisabledKeys만 단일 트랜잭션으로 지우고 다른 계정과 accumulateState는 남긴다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveKeys([KEY_A]);
    await storeB.saveKeys([KEY_B_SAME_APPKEY, KEY_B_SECOND]);
    await storeA.saveEngineDisabledKeys(["fp-a-1"]);
    await storeB.saveEngineDisabledKeys(["fp-b-1"]);
    await storeA.saveAccumulateState(STATE_A);
    await storeB.saveAccumulateState(STATE_B);

    const rwBefore = idb.readwriteTxCount();
    await storeA.clearKeys();
    const rwAfter = idb.readwriteTxCount();

    expect(rwAfter - rwBefore).toBe(1);
    expect(await storeA.keys()).toEqual([]);
    expect(await storeA.engineDisabledKeys()).toEqual([]);
    expect(await storeA.accumulateState()).toEqual(STATE_A);
    expect(await storeB.keys()).toEqual([KEY_B_SAME_APPKEY, KEY_B_SECOND]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b-1"]);
    expect(await storeB.accumulateState()).toEqual(STATE_B);

    const rwAgainBefore = idb.readwriteTxCount();
    await storeA.clearKeys();
    expect(idb.readwriteTxCount() - rwAgainBefore).toBe(0);
  });
});
