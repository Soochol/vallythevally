import { toBase64url } from "./bytes";
import type { VaultAccountId } from "./config";
import { type DisabledKeyUpdate, keyFingerprint, type StoredKey, validAccountNo, validHtsId, type VaultStore } from "./store";
import { defaultVaultKeyLabel } from "../lib/keyShape";

export const LABEL_MAX = 20;
export const MAX_KEYS = 10;

export type KeyChange =
  | { readonly kind: "add"; readonly key: StoredKey; readonly replacesOnlyKey: boolean }
  | { readonly kind: "replace"; readonly id: string; readonly key: StoredKey }
  | { readonly kind: "remove"; readonly id: string }
  | { readonly kind: "restore"; readonly keys: readonly StoredKey[] };

export type KeyChangeRefusal =
  | { readonly kind: "invalid"; readonly problem: string }
  | { readonly kind: "missing" }
  | { readonly kind: "duplicate" }
  | { readonly kind: "full" }
  | { readonly kind: "storage_failed" };

export type KeyChangeResult = { readonly kind: "saved"; readonly replacedBy?: string } | KeyChangeRefusal;

interface PlannedKeys {
  readonly kind: "planned";
  readonly keys: readonly StoredKey[];
  readonly disabled?: DisabledKeyUpdate;
  readonly replacedBy?: string;
}

export const keyIdOf = async (key: Pick<StoredKey, "broker" | "appKey">): Promise<string> => toBase64url(await keyFingerprint(key));

const sameKey = (a: StoredKey, b: StoredKey): boolean => a.broker === b.broker && a.appKey === b.appKey;

function keyProblem(key: StoredKey): string | null {
  if (key.label.length > LABEL_MAX || !key.appKey || !key.appSecret) return "키 이름(20자 이하), 앱키, 시크릿을 모두 넣어 주세요.";
  if (!validHtsId(key.broker, key.htsId ?? "")) return "HTS ID는 입력 칸이 있는 증권사에만, 영문·숫자 16자 이하로 넣어 주세요.";
  if (!validAccountNo(key.broker, key.accountNo ?? "")) return "계좌번호는 입력 칸이 있는 증권사에만, 숫자 8자리-2자리로 넣어 주세요.";
  return null;
}

async function planAdd(stored: readonly StoredKey[], { key, replacesOnlyKey }: Extract<KeyChange, { kind: "add" }>): Promise<PlannedKeys | KeyChangeRefusal> {
  const added: StoredKey = { ...key, label: key.label || defaultVaultKeyLabel(stored.map((other) => other.label), key.broker) };
  const problem = keyProblem(added);
  if (problem !== null) return { kind: "invalid", problem };
  const sameBroker = stored.filter((other) => other.broker === added.broker);
  const replaced = replacesOnlyKey && sameBroker.length === 1 ? sameBroker[0]! : null;
  return {
    kind: "planned",
    keys: [...stored.filter((other) => other !== replaced && !sameKey(other, added)), added],
    ...(replaced === null || sameKey(replaced, added) ? {} : { disabled: { kind: "transfer", from: await keyIdOf(replaced), to: await keyIdOf(added) } }),
  };
}

async function planReplace(stored: readonly StoredKey[], { id, key }: Extract<KeyChange, { kind: "replace" }>): Promise<PlannedKeys | KeyChangeRefusal> {
  const ids = await Promise.all(stored.map(keyIdOf));
  const current = stored[ids.indexOf(id)];
  if (current === undefined) return { kind: "missing" };
  const next: StoredKey = { ...key, broker: current.broker, label: key.label || current.label };
  const problem = keyProblem(next);
  if (problem !== null) return { kind: "invalid", problem };
  if (stored.some((other) => other !== current && sameKey(other, next))) return { kind: "duplicate" };
  const replacedBy = await keyIdOf(next);
  return {
    kind: "planned",
    keys: stored.map((other) => (other === current ? next : other)),
    replacedBy,
    ...(replacedBy === id ? {} : { disabled: { kind: "transfer", from: id, to: replacedBy } }),
  };
}

async function planRemove(stored: readonly StoredKey[], id: string): Promise<PlannedKeys | KeyChangeRefusal> {
  const ids = await Promise.all(stored.map(keyIdOf));
  if (!ids.includes(id)) return { kind: "missing" };
  return { kind: "planned", keys: stored.filter((_, index) => ids[index] !== id), disabled: { kind: "drop", id } };
}

function plan(stored: readonly StoredKey[], change: KeyChange): Promise<PlannedKeys | KeyChangeRefusal> {
  switch (change.kind) {
    case "add":
      return planAdd(stored, change);
    case "replace":
      return planReplace(stored, change);
    case "remove":
      return planRemove(stored, change.id);
    case "restore":
      return Promise.resolve({
        kind: "planned",
        keys: [...stored.filter((other) => !change.keys.some((key) => sameKey(other, key))), ...change.keys],
      });
  }
}

export async function changeKeys(store: VaultStore, account: VaultAccountId, change: KeyChange): Promise<KeyChangeResult> {
  try {
    const scoped = await store.forAccount(account);
    const stored = await scoped.keys();
    const planned = await plan(stored, change);
    if (planned.kind !== "planned") return planned;
    if (planned.keys.length > Math.max(MAX_KEYS, stored.length)) return { kind: "full" };
    await scoped.saveKeys(planned.keys, planned.disabled);
    return { kind: "saved", replacedBy: planned.replacedBy };
  } catch {
    return { kind: "storage_failed" };
  }
}
