import { useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { type PresenceKey, useKeyPresenceStore } from "../../stores/keyPresence";
import type { AppOnlyAccountListing } from "../../vault/engine/keys";
import type { EnginePoolView } from "../../vault/engine/types";
import { webOrderLocked } from "../order/orderAccount";
import { ROW_PROBLEM_TEXT } from "./copy";
import { type DirectKeyState, stateOfKey } from "./keyStates";

export type RowFix = "resume" | "ip" | "takeover" | "key" | "retry";

export interface RowProblem {
  readonly text: string;
  readonly fix: RowFix | null;
}

export interface BrokerRow {
  readonly rowId: string;
  readonly keyId: string | null;
  readonly broker: Broker;
  readonly alias: string;
  readonly account: string | null;
  readonly state: DirectKeyState | "app_only";
  readonly disabled: boolean;
  readonly problem: RowProblem | null;
  readonly appOrderOnly: boolean;
}

export function problemOfKey(key: PresenceKey, pool: EnginePoolView | null): RowProblem | null {
  const state = stateOfKey(key);
  if (state === "off") return { text: ROW_PROBLEM_TEXT.off, fix: "resume" };
  if (pool?.type === "ip_registration_needed") return { text: ROW_PROBLEM_TEXT.ip, fix: "ip" };
  if (state === "elsewhere") return { text: ROW_PROBLEM_TEXT.elsewhere, fix: "takeover" };
  if (state === "reconnect") {
    return key.view?.type === "blocked" && key.view.reason === "token_rejected"
      ? { text: ROW_PROBLEM_TEXT.key, fix: "key" }
      : { text: ROW_PROBLEM_TEXT.reconnect, fix: "retry" };
  }
  return state === "active" ? null : { text: ROW_PROBLEM_TEXT.connecting, fix: null };
}

export function brokerRows(
  keys: readonly PresenceKey[],
  appOnly: readonly AppOnlyAccountListing[],
  accounts: Readonly<Record<string, string>>,
  pool: EnginePoolView | null,
): readonly BrokerRow[] {
  const direct = keys.map((key): BrokerRow => ({
    rowId: `${key.broker}:${key.alias}`,
    keyId: key.id,
    broker: key.broker,
    alias: key.alias,
    account: accounts[key.id] ?? null,
    state: stateOfKey(key),
    disabled: key.disabled,
    problem: problemOfKey(key, pool),
    appOrderOnly: webOrderLocked(key.broker),
  }));
  const stored = appOnly.map((item): BrokerRow => ({
    rowId: `${item.broker}:${item.alias}`,
    keyId: null,
    broker: item.broker,
    alias: item.alias,
    account: item.brokerAccount,
    state: "app_only",
    disabled: false,
    problem: null,
    appOrderOnly: true,
  }));
  return [...direct, ...stored];
}

export function useBrokerRows(): readonly BrokerRow[] {
  const keys = useKeyPresenceStore((state) => state.keys);
  const appOnly = useKeyPresenceStore((state) => state.appOnlyAccounts);
  const accounts = useKeyPresenceStore((state) => state.accounts);
  const pool = useKeyPresenceStore((state) => state.pool);
  return useMemo(() => brokerRows(keys, appOnly, accounts, pool), [keys, appOnly, accounts, pool]);
}
