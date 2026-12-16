import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import { toBase64url } from "../bytes";
import { isBroker, isBrokerAccount } from "../brokerKeys";
import { parseVaultAccountId, type VaultAccountId } from "../config";
import type { EngineKeyListing, VaultBroker, VaultChangeReason } from "../protocol";
import { keyFingerprint, type StoredKey } from "../store";

export const VAULT_CHANGED_CHANNEL = "tikk-vault-changed";

export type VaultBroadcastMessage =
  | { readonly type: "changed"; readonly reason: VaultChangeReason; readonly account: VaultAccountId }
  | { readonly type: "account"; readonly account: VaultAccountId | null }
  | { readonly type: "lock" };

export function parseVaultBroadcast(data: unknown): VaultBroadcastMessage | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.type === "lock") return { type: "lock" };
  if (record.type === "account") {
    if (record.account === null) return { type: "account", account: null };
    const account = parseVaultAccountId(record.account);
    return account === null ? null : { type: "account", account };
  }
  if (record.type === "changed") {
    const reason = record.reason;
    if (reason !== "key_saved" && reason !== "key_removed") return null;
    const account = parseVaultAccountId(record.account);
    return account === null ? null : { type: "changed", reason, account };
  }
  return null;
}

export interface EngineWorkerKey {
  readonly id: string;
  readonly key: { readonly broker: string; readonly label: string; readonly appKey: string; readonly appSecret: string; readonly htsId?: string; readonly accountNo?: string };
  readonly disabled: boolean;
}

export interface AppOnlyAccountListing {
  readonly id: string;
  readonly broker: VaultBroker;
  readonly brokerAccount: string | null;
  readonly alias: string;
}

export interface EngineKeySource {
  keys(): Promise<StoredKey[]>;
  engineDisabledKeys(): Promise<string[]>;
}

export interface EngineKeySet {
  readonly workerKeys: readonly EngineWorkerKey[];
  readonly listing: readonly EngineKeyListing[];
  readonly appOnlyAccounts: readonly AppOnlyAccountListing[];
}

export function connectsDirect(key: Pick<StoredKey, "broker">, kisEnabled = false): boolean {
  if (!isBroker(key.broker)) return false;
  const placement = BROKER_PROFILE[key.broker].placement.web;
  return placement === "direct" || (kisEnabled && key.broker === "kis" && placement === "app_only");
}

export async function engineKeySet(source: EngineKeySource, kisEnabled = false): Promise<EngineKeySet> {
  const [keys, disabled] = await Promise.all([source.keys(), source.engineDisabledKeys()]);
  const off = new Set(disabled);
  const direct = keys.filter((key) => connectsDirect(key, kisEnabled));
  const stored = keys.filter((key) => isBroker(key.broker) && BROKER_PROFILE[key.broker].placement.web === "app_only" && !connectsDirect(key, kisEnabled));
  const printsOf = (list: readonly StoredKey[]) => Promise.all(list.map(async (key) => toBase64url(await keyFingerprint(key))));
  const [prints, storedPrints] = await Promise.all([printsOf(direct), printsOf(stored)]);
  const appOnlyAccounts = stored.map((key, index): AppOnlyAccountListing => ({
    id: storedPrints[index]!,
    broker: key.broker,
    brokerAccount: key.accountNo && isBrokerAccount(key.accountNo) ? key.accountNo : null,
    alias: key.label,
  }));
  return {
    workerKeys: direct.map((key, index) => ({
      id: prints[index]!,
      key: { broker: key.broker, label: key.label, appKey: key.appKey, appSecret: key.appSecret, ...(key.htsId ? { htsId: key.htsId } : {}), ...(key.accountNo ? { accountNo: key.accountNo } : {}) },
      disabled: off.has(prints[index]!),
    })),
    listing: direct.map((key, index) => ({ id: prints[index]!, broker: key.broker, alias: key.label, disabled: off.has(prints[index]!) })),
    appOnlyAccounts,
  };
}

export async function setEngineKeyDisabled(source: EngineKeySource & { saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void> }, id: string, disabled: boolean): Promise<void> {
  const current = new Set(await source.engineDisabledKeys());
  if (disabled) current.add(id);
  else current.delete(id);
  await source.saveEngineDisabledKeys([...current]);
}
