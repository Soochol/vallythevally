import { BROKER_PROFILE, BROKER_PROFILES } from "../api/generated/brokerProfiles";
import type { Broker } from "../api/generated/contract/Broker";
import type { KeyField } from "../api/generated/contract/profile/KeyField";

export const BROKERS_IN_ORDER: readonly Broker[] = BROKER_PROFILES.map((profile) => profile.broker);

export function isBroker(value: unknown): value is Broker {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(BROKER_PROFILE, value);
}

export function takesKeyField(broker: Broker, field: KeyField): boolean {
  return BROKER_PROFILE[broker].keyFields.includes(field);
}

const BROKER_ACCOUNT = /^[0-9-]{1,20}$/;

export function isBrokerAccount(value: unknown): value is string {
  return typeof value === "string" && BROKER_ACCOUNT.test(value);
}

const USER_VISIBLE_DIGITS = 8;
const TAIL_DIGITS = 2;

export const userAccountTail = (account: string): string => normalizeBrokerAccount(account).slice(USER_VISIBLE_DIGITS - TAIL_DIGITS, USER_VISIBLE_DIGITS);

export function normalizeBrokerAccount(account: string): string {
  return account.replace(/[-\s]/g, "");
}

export function sameBrokerAccount(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  return normalizeBrokerAccount(left) === normalizeBrokerAccount(right);
}
