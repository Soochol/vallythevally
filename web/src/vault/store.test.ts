import { afterEach, describe, expect, test, vi } from "vitest";
import { buffer, utf8 } from "./bytes";
import { parseVaultAccountId } from "./config";
import { setEngineKeyDisabled } from "./engine/keys";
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

type StagedOp =
  | { readonly kind: "set"; readonly value: unknown }
  | { readonly kind: "delete" };

interface FakeIdbHarness {
  readonly records: Map<string, unknown>;
  readonly readwriteTxCount: () => number;
  readonly seedLegacy: (id: string, value: unknown) => Promise<void>;
  readonly failNextPutOn: (recordId: string, error?: DOMException) => void;
  readonly abortNextCommit: (error?: DOMException) => void;
}

function installFakeIndexedDb(): FakeIdbHarness {
  const records = new Map<string, unknown>();
  let createdStore = false;
  let rwCount = 0;
  let nextPutFailure: { readonly recordId: string; readonly error: DOMException } | null = null;
  let nextCommitAbort: DOMException | null = null;

  const db = {
    createObjectStore: () => {
      createdStore = true;
      return {};
    },
    transaction: (_name: string, mode: IDBTransactionMode = "readonly") => {
      if (mode === "readwrite") rwCount += 1;
      const staged = new Map<string, StagedOp>();
      let pending = 0;
      let aborted = false;
      let txError: DOMException | null = null;
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          get: (id: string) =>
            track(() => {
              const op = staged.get(id);
              if (op === undefined) return records.get(id);
              return op.kind === "set" ? op.value : undefined;
            }),
          put: (value: unknown, id: string) =>
            track(() => {
              if (aborted) throw txError ?? new DOMException("transaction aborted", "AbortError");
              if (mode === "readwrite" && nextPutFailure !== null && nextPutFailure.recordId === id) {
                const err = nextPutFailure.error;
                nextPutFailure = null;
                aborted = true;
                txError = err;
                tx.error = err;
                throw err;
              }
              staged.set(id, { kind: "set", value });
              return id;
            }),
          delete: (id: string) =>
            track(() => {
              if (aborted) throw txError ?? new DOMException("transaction aborted", "AbortError");
              staged.set(id, { kind: "delete" });
              return undefined;
            }),
        }),
      };
      const finalize = () => {
        if (aborted) {
          tx.error = txError;
          tx.onabort?.();
          return;
        }
        if (mode === "readwrite" && nextCommitAbort !== null) {
          const err = nextCommitAbort;
          nextCommitAbort = null;
          tx.error = err;
          tx.onabort?.();
          return;
        }
        if (mode === "readwrite") {
          for (const [id, op] of staged) {
            if (op.kind === "set") {
              records.set(id, op.value);
            } else {
              records.delete(id);
            }
          }
        }
        tx.oncomplete?.();
      };
      const track = <T>(run: () => T): IDBRequest<T> => {
        pending += 1;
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
          } finally {
            pending -= 1;
            if (pending === 0) {
              queueMicrotask(finalize);
            }
          }
        });
        return req as unknown as IDBRequest<T>;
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
    failNextPutOn: (recordId, error = new DOMException("quota exceeded", "QuotaExceededError")) => {
      nextPutFailure = { recordId, error };
    },
    abortNextCommit: (error = new DOMException("commit aborted", "AbortError")) => {
      nextCommitAbort = error;
    },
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

  test("계정별 engineDisabledKeys가 격리된다", async () => {
    installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveEngineDisabledKeys(["fp-a-1"]);
    await storeB.saveEngineDisabledKeys(["fp-b-1", "fp-b-2"]);

    expect(await storeA.engineDisabledKeys()).toEqual(["fp-a-1"]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b-1", "fp-b-2"]);
  });

  test("옛 모으기 상태 레코드는 계정으로 옮기지 않고 dropAccumulateState로 지운다", async () => {
    const idb = installFakeIndexedDb();
    await idb.seedLegacy("accumulateState", { version: 1 });

    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    await storeA.dropAccumulateState();

    expect([...idb.records.keys()]).not.toContain("accumulateState");
  });

  test("옛 비격리 레코드가 있으면 첫 로그인 계정에 단일 트랜잭션으로 옮기고 두 번째 계정은 비어 있다", async () => {
    const idb = installFakeIndexedDb();
    await idb.seedLegacy("keys", [KEY_A]);
    await idb.seedLegacy("engineDisabledKeys", ["fp-legacy"]);

    const store = await VaultStore.open();
    const rwBefore = idb.readwriteTxCount();
    const storeA = await store.forAccount(ACCOUNT_A);
    const rwAfter = idb.readwriteTxCount();
    expect(rwAfter - rwBefore).toBe(1);

    expect(await storeA.keys()).toEqual([KEY_A]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-legacy"]);

    const storeB = await store.forAccount(ACCOUNT_B);
    expect(await storeB.keys()).toEqual([]);
    expect(await storeB.engineDisabledKeys()).toEqual([]);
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

  test("clearKeys는 대상 계정의 keys와 engineDisabledKeys만 단일 트랜잭션으로 지우고 다른 계정은 남긴다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveKeys([KEY_A]);
    await storeB.saveKeys([KEY_B_SAME_APPKEY, KEY_B_SECOND]);
    await storeA.saveEngineDisabledKeys(["fp-a-1"]);
    await storeB.saveEngineDisabledKeys(["fp-b-1"]);

    const rwBefore = idb.readwriteTxCount();
    await storeA.clearKeys();
    const rwAfter = idb.readwriteTxCount();

    expect(rwAfter - rwBefore).toBe(1);
    expect(await storeA.keys()).toEqual([]);
    expect(await storeA.engineDisabledKeys()).toEqual([]);
    expect(await storeB.keys()).toEqual([KEY_B_SAME_APPKEY, KEY_B_SECOND]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b-1"]);

    const rwAgainBefore = idb.readwriteTxCount();
    await storeA.clearKeys();
    expect(idb.readwriteTxCount() - rwAgainBefore).toBe(0);
  });

  test("saveKeys transfer는 단일 readwrite 트랜잭션으로 keys와 꺼짐 표시를 함께 옮기고 다른 계정과 상태를 보존한다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveKeys([KEY_A]);
    await storeB.saveKeys([KEY_B_SAME_APPKEY]);
    await storeA.saveEngineDisabledKeys(["fp-from", "fp-other"]);
    await storeB.saveEngineDisabledKeys(["fp-b-1"]);

    const rwBefore = idb.readwriteTxCount();
    await storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-from", to: "fp-to" });
    const rwAfter = idb.readwriteTxCount();

    expect(rwAfter - rwBefore).toBe(1);
    expect(await storeA.keys()).toEqual([KEY_B_SECOND]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-other", "fp-to"]);
    expect(await storeB.keys()).toEqual([KEY_B_SAME_APPKEY]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b-1"]);
  });

  test("saveKeys transfer는 from 미포함·동일 id·to 이미 포함 경계를 올바르게 처리한다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);

    await storeA.saveKeys([KEY_A]);
    await storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-missing", to: "fp-to" });
    expect(idb.records.has("engineDisabledKeys")).toBe(false);
    expect(await storeA.engineDisabledKeys()).toEqual([]);

    await storeA.saveEngineDisabledKeys(["fp-a", "fp-b"]);
    const disabledBeforeSame = idb.records.get("engineDisabledKeys");
    await storeA.saveKeys([KEY_A], { kind: "transfer", from: "fp-a", to: "fp-a" });
    expect(idb.records.get("engineDisabledKeys")).toBe(disabledBeforeSame);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-a", "fp-b"]);

    const disabledBeforeAbsent = idb.records.get("engineDisabledKeys");
    await storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-other", to: "fp-c" });
    expect(idb.records.get("engineDisabledKeys")).toBe(disabledBeforeAbsent);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-a", "fp-b"]);

    await storeA.saveKeys([KEY_A], { kind: "transfer", from: "fp-a", to: "fp-b" });
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-b"]);
  });

  test("saveKeys drop은 단일 readwrite 트랜잭션으로 keys와 꺼짐 표시를 함께 지우고 대상이 없으면 engineDisabledKeys를 건드리지 않는다", async () => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);
    const storeB = await store.forAccount(ACCOUNT_B);

    await storeA.saveKeys([KEY_A]);
    await storeA.saveKeys([], { kind: "drop", id: "fp-missing" });
    expect(idb.records.has("engineDisabledKeys")).toBe(false);

    await storeA.saveKeys([KEY_A, KEY_B_SECOND]);
    await storeA.saveEngineDisabledKeys(["fp-a", "fp-keep"]);
    await storeB.saveEngineDisabledKeys(["fp-b"]);

    const rwBefore = idb.readwriteTxCount();
    await storeA.saveKeys([KEY_B_SECOND], { kind: "drop", id: "fp-a" });
    const rwAfter = idb.readwriteTxCount();

    expect(rwAfter - rwBefore).toBe(1);
    expect(await storeA.keys()).toEqual([KEY_B_SECOND]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-keep"]);
    expect(await storeB.engineDisabledKeys()).toEqual(["fp-b"]);

    const disabledBeforeNoop = idb.records.get("engineDisabledKeys");
    await storeA.saveKeys([], { kind: "drop", id: "fp-not-there" });
    expect(idb.records.get("engineDisabledKeys")).toBe(disabledBeforeNoop);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-keep"]);
  });

  test("saveEngineDisabledKeys 직후 이어진 saveKeys transfer·drop이 락 안에서 최신 꺼짐 목록을 읽어 반영한다", async () => {
    installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);

    await storeA.saveKeys([KEY_A]);
    await storeA.saveEngineDisabledKeys(["fp-old"]);

    await Promise.all([
      storeA.saveEngineDisabledKeys(["fp-old", "fp-keep"]),
      storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-old", to: "fp-new" }),
    ]);

    expect(await storeA.keys()).toEqual([KEY_B_SECOND]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-keep", "fp-new"]);

    await Promise.all([
      storeA.saveEngineDisabledKeys(["fp-keep", "fp-new", "fp-added"]),
      storeA.saveKeys([], { kind: "drop", id: "fp-new" }),
    ]);

    expect(await storeA.keys()).toEqual([]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-keep", "fp-added"]);
  });

  test("setEngineKeyDisabled가 saveKeys transfer·drop과 어느 순서로 겹쳐도 토글·이동·삭제가 유실되지 않는다", async () => {
    installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);

    await storeA.saveKeys([KEY_A]);
    await storeA.saveEngineDisabledKeys(["fp-old"]);

    await Promise.all([
      setEngineKeyDisabled(storeA, "fp-other", true),
      storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-old", to: "fp-new" }),
    ]);
    expect((await storeA.engineDisabledKeys()).sort()).toEqual(["fp-new", "fp-other"]);

    await storeA.saveEngineDisabledKeys(["fp-old"]);
    await Promise.all([
      storeA.saveKeys([KEY_B_SECOND], { kind: "transfer", from: "fp-old", to: "fp-new" }),
      setEngineKeyDisabled(storeA, "fp-other", true),
    ]);
    expect((await storeA.engineDisabledKeys()).sort()).toEqual(["fp-new", "fp-other"]);

    await storeA.saveEngineDisabledKeys(["fp-old"]);
    await Promise.all([
      setEngineKeyDisabled(storeA, "fp-other", true),
      storeA.saveKeys([], { kind: "drop", id: "fp-old" }),
    ]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-other"]);

    await storeA.saveEngineDisabledKeys(["fp-old"]);
    await Promise.all([
      storeA.saveKeys([], { kind: "drop", id: "fp-old" }),
      setEngineKeyDisabled(storeA, "fp-other", true),
    ]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-other"]);

    await storeA.saveEngineDisabledKeys([]);
    await Promise.all([
      setEngineKeyDisabled(storeA, "fp-first", true),
      setEngineKeyDisabled(storeA, "fp-second", true),
    ]);
    expect((await storeA.engineDisabledKeys()).sort()).toEqual(["fp-first", "fp-second"]);
  });

  test.each([
    {
      name: "transfer에서 engineDisabledKeys put 실패",
      update: { kind: "transfer" as const, from: "fp-old", to: "fp-new" },
      nextKeys: [KEY_B_SECOND],
      fault: (idb: FakeIdbHarness) => idb.failNextPutOn("engineDisabledKeys", new DOMException("quota exceeded", "QuotaExceededError")),
    },
    {
      name: "transfer에서 커밋 중단",
      update: { kind: "transfer" as const, from: "fp-old", to: "fp-new" },
      nextKeys: [KEY_B_SECOND],
      fault: (idb: FakeIdbHarness) => idb.abortNextCommit(new DOMException("commit aborted", "AbortError")),
    },
    {
      name: "drop에서 engineDisabledKeys put 실패",
      update: { kind: "drop" as const, id: "fp-old" },
      nextKeys: [] as StoredKey[],
      fault: (idb: FakeIdbHarness) => idb.failNextPutOn("engineDisabledKeys", new DOMException("quota exceeded", "QuotaExceededError")),
    },
    {
      name: "drop에서 커밋 중단",
      update: { kind: "drop" as const, id: "fp-old" },
      nextKeys: [] as StoredKey[],
      fault: (idb: FakeIdbHarness) => idb.abortNextCommit(new DOMException("commit aborted", "AbortError")),
    },
  ])("$name 시 트랜잭션이 원자적으로 롤백되어 keys와 engineDisabledKeys 모두 이전 상태를 유지한다", async ({ update, nextKeys, fault }) => {
    const idb = installFakeIndexedDb();
    const store = await VaultStore.open();
    const storeA = await store.forAccount(ACCOUNT_A);

    await storeA.saveKeys([KEY_A]);
    await storeA.saveEngineDisabledKeys(["fp-old", "fp-keep"]);
    const keysSealedBefore = idb.records.get("keys");
    const disabledSealedBefore = idb.records.get("engineDisabledKeys");

    fault(idb);
    await expect(storeA.saveKeys(nextKeys, update)).rejects.toThrow();

    expect(idb.records.get("keys")).toBe(keysSealedBefore);
    expect(idb.records.get("engineDisabledKeys")).toBe(disabledSealedBefore);
    expect(await storeA.keys()).toEqual([KEY_A]);
    expect(await storeA.engineDisabledKeys()).toEqual(["fp-old", "fp-keep"]);
  });
});
