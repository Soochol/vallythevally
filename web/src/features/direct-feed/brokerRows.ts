import { useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { brokerOrder, BROKERS } from "../../lib/brokers";
import { installedDirectControls } from "../../feed/direct/controls";
import { countsAsSeatKey, isKeyIpBlocked, kiwoomSeatReadyCount, type PresenceKey, useKeyPresenceStore } from "../../stores/keyPresence";
import type { AppOnlyAccountListing } from "../../vault/engine/keys";
import type { EnginePoolView } from "../../vault/engine/types";
import { webOrderLocked } from "../order/orderAccount";
import {
  APP_ORDER_TEXT,
  laneLimitText,
  laneSeatsText,
  REALTIME_STOPPED_TEXT,
  ROW_APP_CONNECTED_TEXT,
  ROW_CONNECTED_TEXT,
  ROW_PROBLEM_TEXT,
  SEATS_PER_KEY,
  seatTotal,
  TOSS_AUTH_REVOKED_TEXT,
} from "../../vault-client/directFeedCopy";
import { conditionOfKey, type DirectKeyState, stateOfKey } from "../../vault-client/keyStates";

export type RowFix = "resume" | "ip" | "takeover" | "key" | "retry";

export type RowLink = "direct" | "relay" | "app_only";

export type RowStatusTone = "ok" | "bad" | "muted";

export interface RowStatus {
  readonly tone: RowStatusTone;
  readonly text: string;
  readonly fix: RowFix | null;
}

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

export interface BrokerGroupModel {
  readonly broker: Broker;
  readonly subtitle: string | null;
  readonly subtitleOff: boolean;
  readonly ipRefused: boolean;
  readonly rows: readonly BrokerRow[];
}

const PROBLEM_TONE: Readonly<Record<RowFix, RowStatusTone>> = {
  resume: "muted",
  takeover: "muted",
  ip: "bad",
  key: "bad",
  retry: "bad",
};

export function problemOfKey(key: PresenceKey, pool: EnginePoolView | null): RowProblem | null {
  const condition = conditionOfKey(key);
  if (condition === "off") return { text: ROW_PROBLEM_TEXT.off, fix: "resume" };
  if (condition === "ip_blocked") return { text: ROW_PROBLEM_TEXT.ip, fix: "ip" };
  if (key.broker === "kiwoom" && pool?.type === "ip_registration_needed") return { text: ROW_PROBLEM_TEXT.ip, fix: "ip" };
  if (condition === "elsewhere") return { text: ROW_PROBLEM_TEXT.elsewhere, fix: "takeover" };
  if (condition === "rejected") return { text: ROW_PROBLEM_TEXT.key, fix: "key" };
  if (condition === "lost") {
    return { text: key.broker === "toss" ? TOSS_AUTH_REVOKED_TEXT : ROW_PROBLEM_TEXT.reconnect, fix: "retry" };
  }
  return condition === "active" ? null : { text: ROW_PROBLEM_TEXT.connecting, fix: null };
}

export function rowStatusOf(row: BrokerRow): RowStatus {
  if (row.link === "app_only") return { tone: "muted", text: ROW_APP_CONNECTED_TEXT, fix: null };
  if (row.problem === null) return { tone: "ok", text: ROW_CONNECTED_TEXT, fix: null };
  return {
    tone: row.problem.fix === null ? "muted" : PROBLEM_TONE[row.problem.fix],
    text: row.problem.text,
    fix: row.problem.fix,
  };
}

function directNoteOf(key: PresenceKey): string | null {
  if (key.broker === "kiwoom" && countsAsSeatKey(key)) return laneSeatsText(SEATS_PER_KEY);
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

export function brokerGroups(
  rows: readonly BrokerRow[],
  pool: EnginePoolView | null,
  kiwoomSeats: number,
): readonly BrokerGroupModel[] {
  const groups: BrokerGroupModel[] = [];
  for (const broker of brokerOrder()) {
    const groupRows = rows.filter((row) => row.broker === broker);
    if (groupRows.length === 0) continue;
    const ipRefused =
      (broker === "kiwoom" && pool?.type === "ip_registration_needed") ||
      groupRows.some((row) => row.problem?.fix === "ip");
    const limit = BROKERS[broker].realtimeLimit;
    const subtitle =
      broker === "kiwoom"
        ? ipRefused
          ? REALTIME_STOPPED_TEXT
          : laneSeatsText(kiwoomSeats)
        : groupRows.some((row) => row.appOrderOnly)
          ? APP_ORDER_TEXT
          : limit !== null
            ? laneLimitText(limit)
            : null;
    groups.push({
      broker,
      subtitle,
      subtitleOff: broker === "kiwoom" && (ipRefused || kiwoomSeats === 0),
      ipRefused,
      rows: groupRows,
    });
  }
  return groups;
}

export function ipRefusedBrokers(pool: EnginePoolView | null, keys: readonly PresenceKey[]): readonly Broker[] {
  const refused = new Set<Broker>(keys.filter(isKeyIpBlocked).map((key) => key.broker));
  if (pool?.type === "ip_registration_needed") refused.add("kiwoom");
  return brokerOrder().filter((broker) => refused.has(broker));
}

export function reconnectIpRefused(broker?: Broker): void {
  const controls = installedDirectControls();
  if (!controls) return;
  const { pool, keys } = useKeyPresenceStore.getState();
  const ipBlockedKeys = keys.filter((key) => isKeyIpBlocked(key) && (broker === undefined || key.broker === broker));
  const reconnectKiwoom =
    broker === "kiwoom" ||
    (broker === undefined && (pool?.type === "ip_registration_needed" || ipBlockedKeys.length === 0));
  if (reconnectKiwoom) controls.reconnect();
  for (const key of ipBlockedKeys) controls.retry(key.id);
}

export function useBrokerRows(): readonly BrokerRow[] {
  const keys = useKeyPresenceStore((state) => state.keys);
  const appOnly = useKeyPresenceStore((state) => state.appOnlyAccounts);
  const accounts = useKeyPresenceStore((state) => state.accounts);
  const pool = useKeyPresenceStore((state) => state.pool);
  return useMemo(() => brokerRows(keys, appOnly, accounts, pool), [keys, appOnly, accounts, pool]);
}

export function useBrokerGroups(): readonly BrokerGroupModel[] {
  const rows = useBrokerRows();
  const pool = useKeyPresenceStore((state) => state.pool);
  const kiwoomSeats = useKeyPresenceStore((state) => seatTotal(kiwoomSeatReadyCount(state)));
  return useMemo(() => brokerGroups(rows, pool, kiwoomSeats), [rows, pool, kiwoomSeats]);
}
