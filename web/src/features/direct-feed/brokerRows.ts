import { useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { BROKERS } from "../../lib/brokers";
import { countsAsSeatKey, type PresenceKey, usableDirectKeyCount, useKeyPresenceStore } from "../../stores/keyPresence";
import type { AppOnlyAccountListing } from "../../vault/engine/keys";
import type { EnginePoolView } from "../../vault/engine/types";
import { webOrderLocked } from "../order/orderAccount";
import { laneLimitText, laneSeatsText, ROW_PROBLEM_TEXT, SEATS_PER_KEY, seatTotal } from "../../vault-client/directFeedCopy";
import { conditionOfKey, type DirectKeyState, stateOfKey } from "../../vault-client/keyStates";

export type RowFix = "resume" | "ip" | "takeover" | "key" | "retry";

export type RowLink = "direct" | "relay" | "app_only";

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
  readonly link: RowLink;
  readonly directNote: string | null;
  readonly disabled: boolean;
  readonly problem: RowProblem | null;
  readonly appOrderOnly: boolean;
}

export function problemOfKey(key: PresenceKey, pool: EnginePoolView | null): RowProblem | null {
  const condition = conditionOfKey(key);
  if (condition === "off") return { text: ROW_PROBLEM_TEXT.off, fix: "resume" };
  if (pool?.type === "ip_registration_needed") return { text: ROW_PROBLEM_TEXT.ip, fix: "ip" };
  if (condition === "elsewhere") return { text: ROW_PROBLEM_TEXT.elsewhere, fix: "takeover" };
  if (condition === "rejected") return { text: ROW_PROBLEM_TEXT.key, fix: "key" };
  if (condition === "lost") return { text: ROW_PROBLEM_TEXT.reconnect, fix: "retry" };
  return condition === "active" ? null : { text: ROW_PROBLEM_TEXT.connecting, fix: null };
}

function directNoteOf(key: PresenceKey): string | null {
  if (countsAsSeatKey(key)) return laneSeatsText(SEATS_PER_KEY);
  const limit = BROKERS[key.broker].realtimeLimit;
  return limit === null ? null : laneLimitText(limit);
}

export function brokerRows(
  keys: readonly PresenceKey[],
  appOnly: readonly AppOnlyAccountListing[],
  accounts: Readonly<Record<string, string>>,
  pool: EnginePoolView | null,
): readonly BrokerRow[] {
  const direct = keys.map((key): BrokerRow => {
    const problem = problemOfKey(key, pool);
    return {
      rowId: key.id,
      keyId: key.id,
      broker: key.broker,
      alias: key.alias,
      account: accounts[key.id] ?? null,
      state: stateOfKey(key),
      link: problem === null ? "direct" : "relay",
      directNote: problem === null ? directNoteOf(key) : null,
      disabled: key.disabled,
      problem,
      appOrderOnly: webOrderLocked(key.broker),
    };
  });
  const stored = appOnly.map((item): BrokerRow => ({
    rowId: item.id,
    keyId: null,
    broker: item.broker,
    alias: item.alias,
    account: item.brokerAccount,
    state: "app_only",
    link: "app_only",
    directNote: null,
    disabled: false,
    problem: null,
    appOrderOnly: true,
  }));
  return [...direct, ...stored];
}

export const usableSeatTotal = (state: Parameters<typeof usableDirectKeyCount>[0]): number => seatTotal(usableDirectKeyCount(state));

export function useBrokerRows(): readonly BrokerRow[] {
  const keys = useKeyPresenceStore((state) => state.keys);
  const appOnly = useKeyPresenceStore((state) => state.appOnlyAccounts);
  const accounts = useKeyPresenceStore((state) => state.accounts);
  const pool = useKeyPresenceStore((state) => state.pool);
  return useMemo(() => brokerRows(keys, appOnly, accounts, pool), [keys, appOnly, accounts, pool]);
}

export const useSeatTotal = (): number => useKeyPresenceStore(usableSeatTotal);
