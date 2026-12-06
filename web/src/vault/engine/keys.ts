import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import { toBase64url } from "../bytes";
import { isBroker } from "../brokerKeys";
import type { EngineKeyListing } from "../protocol";
import { keyFingerprint, type StoredKey } from "../store";

export const VAULT_CHANGED_CHANNEL = "tikk-vault-changed";

export interface EngineWorkerKey {
  readonly id: string;
  readonly key: { readonly broker: string; readonly label: string; readonly appKey: string; readonly appSecret: string; readonly htsId?: string; readonly accountNo?: string };
  readonly disabled: boolean;
}

export interface EngineKeySource {
  keys(): Promise<StoredKey[]>;
  engineDisabledKeys(): Promise<string[]>;
}

export interface EngineKeySet {
  readonly workerKeys: readonly EngineWorkerKey[];
  readonly listing: readonly EngineKeyListing[];
}

export function connectsDirect(key: Pick<StoredKey, "broker">): boolean {
  return isBroker(key.broker) && BROKER_PROFILE[key.broker].placement.web === "direct";
}

export async function engineKeySet(source: EngineKeySource): Promise<EngineKeySet> {
  const [keys, disabled] = await Promise.all([source.keys(), source.engineDisabledKeys()]);
  const off = new Set(disabled);
  const direct = keys.filter(connectsDirect);
  const prints = await Promise.all(direct.map(async (key) => toBase64url(await keyFingerprint(key))));
  return {
    workerKeys: direct.map((key, index) => ({
      id: prints[index]!,
      key: { broker: key.broker, label: key.label, appKey: key.appKey, appSecret: key.appSecret, ...(key.htsId ? { htsId: key.htsId } : {}), ...(key.accountNo ? { accountNo: key.accountNo } : {}) },
      disabled: off.has(prints[index]!),
    })),
    listing: direct.map((key, index) => ({ id: prints[index]!, broker: key.broker, alias: key.label, disabled: off.has(prints[index]!) })),
  };
}

export async function setEngineKeyDisabled(source: EngineKeySource & { saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void> }, id: string, disabled: boolean): Promise<void> {
  const current = new Set(await source.engineDisabledKeys());
  if (disabled) current.add(id);
  else current.delete(id);
  await source.saveEngineDisabledKeys([...current]);
}
