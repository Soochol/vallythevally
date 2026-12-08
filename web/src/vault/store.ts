import type { PersistedAccumulateState } from "../accumulate-engine/persistedState";
import { buffer, concat, utf8 } from "./bytes";
import { takesKeyField } from "./brokerKeys";
import type { VaultBroker } from "./protocol";

const DB_NAME = "tikk-vault";
const STORE = "vault";
const BROKER_KEY_CONTEXT = utf8("tikk-broker-key-v1\0");
const BROKER_WIRE: Record<VaultBroker, number> = { kiwoom: 1, kis: 2 };
const ACCOUNT_NO_MAX = 20;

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

export interface StoredToken {
  readonly broker: VaultBroker;
  readonly keyFingerprint: string;
  readonly accessToken: string;
  readonly approvalKey?: string;
  readonly expiresAt: number;
  readonly proof: string;
}

interface Sealed {
  readonly iv: Uint8Array;
  readonly data: Uint8Array;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function keyFingerprint(key: Pick<StoredKey, "broker" | "appKey">): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(concat(BROKER_KEY_CONTEXT, Uint8Array.of(BROKER_WIRE[key.broker]), utf8(key.appKey)))));
}

export class VaultStore {
  private constructor(
    private readonly db: IDBDatabase,
    private readonly wrap: CryptoKey,
    readonly returnKey: CryptoKeyPair,
    readonly returnPublic: Uint8Array,
  ) {}

  static async open(): Promise<VaultStore> {
    const init = async (): Promise<VaultStore> => {
      const opening = indexedDB.open(DB_NAME, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      const db = await request(opening);
      const read = <T>(id: string) => request(db.transaction(STORE, "readonly").objectStore(STORE).get(id)) as Promise<T | undefined>;
      const write = (id: string, value: unknown) => request(db.transaction(STORE, "readwrite").objectStore(STORE).put(value, id));
      let wrap = await read<CryptoKey>("wrap");
      if (!wrap) {
        wrap = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await write("wrap", wrap);
      }
      let returnKey = await read<{ pair: CryptoKeyPair; public: Uint8Array }>("return");
      if (!returnKey) {
        const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
        returnKey = { pair, public: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
        await write("return", returnKey);
      }
      return new VaultStore(db, wrap, returnKey.pair, returnKey.public);
    };
    return typeof navigator !== "undefined" && navigator.locks ? navigator.locks.request("tikk-vault-init", init) : init();
  }

  private async load<T>(id: string, fallback: T): Promise<T> {
    const sealed = (await request(this.db.transaction(STORE, "readonly").objectStore(STORE).get(id))) as Sealed | undefined;
    if (!sealed) return fallback;
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buffer(sealed.iv) }, this.wrap, buffer(sealed.data)));
    const value = JSON.parse(new TextDecoder().decode(plain)) as T;
    plain.fill(0);
    return value;
  }

  private async save(id: string, value: unknown): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = utf8(JSON.stringify(value));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buffer(iv) }, this.wrap, buffer(plain)));
    plain.fill(0);
    await request(this.db.transaction(STORE, "readwrite").objectStore(STORE).put({ iv, data } satisfies Sealed, id));
  }

  keys(): Promise<StoredKey[]> {
    return this.load<StoredKey[]>("keys", []);
  }

  saveKeys(keys: readonly StoredKey[]): Promise<void> {
    return this.save("keys", keys);
  }

  engineDisabledKeys(): Promise<string[]> {
    return this.load<string[]>("engineDisabledKeys", []);
  }

  saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void> {
    return this.save("engineDisabledKeys", fingerprints);
  }

  engineOrderSwitch(): Promise<{ enabled: boolean; signedAtMs: number } | null> {
    return this.load<{ enabled: boolean; signedAtMs: number } | null>("engineOrderSwitch", null);
  }

  saveEngineOrderSwitch(state: { enabled: boolean; signedAtMs: number }): Promise<void> {
    return this.save("engineOrderSwitch", state);
  }

  accumulateState(): Promise<unknown | null> {
    return this.load<unknown | null>("accumulateState", null);
  }

  saveAccumulateState(state: PersistedAccumulateState): Promise<void> {
    return this.save("accumulateState", state);
  }

  async dropOrderJournal(): Promise<void> {
    await request(this.db.transaction(STORE, "readwrite").objectStore(STORE).delete("orderJournal"));
  }

  tokens(): Promise<StoredToken[]> {
    return this.load<StoredToken[]>("tokens", []);
  }

  saveTokens(tokens: readonly StoredToken[]): Promise<void> {
    return this.save("tokens", tokens);
  }
}
