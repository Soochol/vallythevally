import { useEffect, useRef, useState } from "react";
import { useAccumulateWorkerStore } from "../../accumulate-engine/workerStore";
import type { Broker } from "../../api/generated/contract/Broker";
import { withReadRetry } from "../../api/retry";
import type { EngineState, VaultReport } from "../../feed/enginePort";
import { accountRefOf } from "../../orders/orders";
import { ordersRuntime } from "../../orders/start";
import { fetchRules, type StoredRule } from "../../session/accumulate";
import { isBrokerDirectHere, isDesktopApp } from "../../shell";
import { useKeyPresenceStore, type PresenceKey } from "../../stores/keyPresence";
import type { AppOnlyAccountListing } from "../../vault/engine/keys";
import type { KeyStorage } from "./accountMenuView";

export type OpenOrdersNotice =
  | { readonly kind: "none" }
  | { readonly kind: "checking" }
  | { readonly kind: "open"; readonly count: number }
  | { readonly kind: "failed"; readonly knownCount: number };

export type AccumulateNotice =
  | { readonly kind: "none" }
  | { readonly kind: "active_live" };

export interface LogoutPreflight {
  readonly hasDeviceKeys: boolean;
  readonly openOrders: OpenOrdersNotice;
  readonly accumulate: AccumulateNotice;
}

export interface LogoutOrdersSource {
  openOrders(account: string | null): Promise<{ readonly orders: readonly unknown[] }>;
}

export interface LogoutPreflightDeps {
  readonly orders?: () => LogoutOrdersSource | null;
  readonly isDesktopApp?: () => boolean;
  readonly fetchRules?: (signal?: AbortSignal) => Promise<readonly StoredRule[]>;
  readonly now?: () => number;
  readonly isBrokerDirectHere?: (broker: Broker) => boolean;
}

export interface PresenceKeySummary {
  readonly vault: VaultReport;
  readonly engine: EngineState;
  readonly keys: readonly PresenceKey[];
  readonly appOnlyAccounts: readonly AppOnlyAccountListing[];
}

export type DirectOpenOrderPlan =
  | { readonly kind: "none" }
  | { readonly kind: "checking" }
  | { readonly kind: "failed" }
  | { readonly kind: "query"; readonly targets: readonly string[]; readonly hasUncheckable: boolean };

export function hasStoredDeviceKeys(presence: Pick<PresenceKeySummary, "vault" | "keys" | "appOnlyAccounts">): boolean {
  if (presence.vault.type === "keys") return presence.vault.count > 0;
  if (presence.vault.type === "silent") return false;
  return presence.keys.length > 0 || presence.appOnlyAccounts.length > 0;
}

function isKeySettling(key: Pick<PresenceKey, "broker" | "owner" | "view" | "account">): boolean {
  if (key.owner === "elsewhere" || key.owner === "taken_over") return false;
  if (key.owner === "pending") return key.view === null || key.view.type === "issuing" || key.view.type === "waiting" || key.view.type === "disabled";
  if (key.broker === "kiwoom" && key.account === null && key.view?.type === "ready") return true;
  return key.view === null || key.view.type === "issuing" || key.view.type === "waiting";
}

function isKeyReadyToQuery(key: Pick<PresenceKey, "owner" | "view" | "account">): boolean {
  return key.account !== null && key.owner === "owned" && key.view?.type === "ready";
}

export function planDirectOpenOrders(
  presence: PresenceKeySummary,
  directHere: (broker: Broker) => boolean = isBrokerDirectHere,
): DirectOpenOrderPlan {
  if (!hasStoredDeviceKeys(presence)) return { kind: "none" };
  if (presence.engine === "unavailable") return { kind: "failed" };
  if (presence.engine === "off" || presence.engine === "starting") {
    return presence.vault.type === "keys" && presence.vault.count > 0 ? { kind: "checking" } : { kind: "failed" };
  }
  if (presence.keys.length === 0 && presence.appOnlyAccounts.length === 0) return { kind: "checking" };

  const directKeys = presence.keys.filter((key) => !key.disabled && directHere(key.broker));
  if (directKeys.length === 0) return { kind: "none" };

  const seen = new Set<string>();
  const targets: string[] = [];
  let anySettling = false;
  let hasUncheckable = false;

  for (const key of directKeys) {
    if (isKeyReadyToQuery(key)) {
      const ref = accountRefOf({ broker: key.broker, brokerAccount: key.account! });
      if (!seen.has(ref)) {
        seen.add(ref);
        targets.push(ref);
      }
      continue;
    }
    if (isKeySettling(key)) {
      anySettling = true;
      continue;
    }
    hasUncheckable = true;
  }

  if (anySettling) return { kind: "checking" };
  if (targets.length === 0) return { kind: "failed" };
  return { kind: "query", targets, hasUncheckable };
}

export function summarizeOpenOrders(
  results: readonly PromiseSettledResult<number>[],
  hasUncheckable = false,
): OpenOrdersNotice {
  let count = 0;
  let anyRejected = false;
  for (const result of results) {
    if (result.status === "fulfilled") count += result.value;
    else anyRejected = true;
  }
  if (anyRejected || hasUncheckable) return { kind: "failed", knownCount: count };
  return count > 0 ? { kind: "open", count } : { kind: "none" };
}

export function hasActiveLiveAccumulateRule(rules: readonly StoredRule[], nowMs: number): boolean {
  return rules.some((entry) => entry.signed.rule.expiresAtMs > nowMs);
}

const LOGOUT_WARNING_KEEP: Record<KeyStorage, string> = {
  browser_vault: "이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.",
  keychain: "이 기기의 로그인이 끝납니다. 키는 이 PC 키체인에 남습니다.",
};

const LOGOUT_WARNING_CLEAR =
  "이 기기의 로그인이 끝나고, 이 계정의 증권사 키를 이 기기에서 지웁니다. 다른 계정 키와 서버 동기화 묶음은 남습니다.";

export function logoutWarningText(storage: KeyStorage, clearDeviceKeys: boolean): string {
  return clearDeviceKeys ? LOGOUT_WARNING_CLEAR : LOGOUT_WARNING_KEEP[storage];
}

type AsyncOpenOrderResult = {
  readonly signature: string;
  readonly notice: OpenOrdersNotice;
};

type RuleFetchState =
  | { readonly status: "loaded"; readonly rules: readonly StoredRule[] }
  | { readonly status: "failed" };

const defaultOrdersSource = (): LogoutOrdersSource | null => ordersRuntime()?.orders ?? null;

export function useLogoutPreflight(deps?: LogoutPreflightDeps): LogoutPreflight {
  const vault = useKeyPresenceStore((state) => state.vault);
  const engine = useKeyPresenceStore((state) => state.engine);
  const keys = useKeyPresenceStore((state) => state.keys);
  const appOnlyAccounts = useKeyPresenceStore((state) => state.appOnlyAccounts);
  const workerSnapshot = useAccumulateWorkerStore((state) => state.snapshot);

  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [asyncOpenOrders, setAsyncOpenOrders] = useState<AsyncOpenOrderResult | null>(null);
  const [ruleState, setRuleState] = useState<RuleFetchState | null>(null);

  const directHere = deps?.isBrokerDirectHere ?? isBrokerDirectHere;
  const presence: PresenceKeySummary = { vault, engine, keys, appOnlyAccounts };
  const hasDeviceKeys = hasStoredDeviceKeys(presence);
  const plan = planDirectOpenOrders(presence, directHere);
  const queryTargets = plan.kind === "query" ? plan.targets : null;
  const hasUncheckable = plan.kind === "query" && plan.hasUncheckable;
  const querySignature = queryTargets === null ? "" : `${queryTargets.join("|")}#${hasUncheckable ? "1" : "0"}`;
  const ordersClient = (deps?.orders ?? defaultOrdersSource)();
  const ordersClientRef = useRef(ordersClient);
  ordersClientRef.current = ordersClient;
  const hasOrdersClient = ordersClient !== null;

  const desktop = (deps?.isDesktopApp ?? isDesktopApp)();
  const paused = workerSnapshot?.paused === true;

  useEffect(() => {
    if (querySignature === "" || !hasOrdersClient) {
      setAsyncOpenOrders(null);
      return;
    }
    const client = ordersClientRef.current;
    if (client === null) {
      setAsyncOpenOrders(null);
      return;
    }
    let cancelled = false;
    const [rawTargets, uncheckableFlag] = querySignature.split("#");
    const targetList = rawTargets!.split("|");
    const uncheckable = uncheckableFlag === "1";
    void Promise.allSettled(targetList.map((ref) => client.openOrders(ref).then((result) => result.orders.length))).then((results) => {
      if (cancelled) return;
      setAsyncOpenOrders({ signature: querySignature, notice: summarizeOpenOrders(results, uncheckable) });
    });
    return () => {
      cancelled = true;
    };
  }, [querySignature, hasOrdersClient]);

  useEffect(() => {
    if (!desktop || paused) {
      setRuleState(null);
      return;
    }
    const controller = new AbortController();
    const loadRules = depsRef.current?.fetchRules ?? fetchRules;
    void withReadRetry((s) => loadRules(s), controller.signal).then(
      (rules) => {
        if (!controller.signal.aborted) setRuleState({ status: "loaded", rules });
      },
      () => {
        if (!controller.signal.aborted) setRuleState({ status: "failed" });
      },
    );
    return () => {
      controller.abort();
    };
  }, [desktop, paused]);

  let openOrders: OpenOrdersNotice;
  switch (plan.kind) {
    case "none":
      openOrders = { kind: "none" };
      break;
    case "checking":
      openOrders = { kind: "checking" };
      break;
    case "failed":
      openOrders = { kind: "failed", knownCount: 0 };
      break;
    case "query":
      if (!hasOrdersClient) {
        openOrders = { kind: "failed", knownCount: 0 };
      } else if (asyncOpenOrders !== null && asyncOpenOrders.signature === querySignature) {
        openOrders = asyncOpenOrders.notice;
      } else {
        openOrders = { kind: "checking" };
      }
      break;
  }

  let accumulate: AccumulateNotice = { kind: "none" };
  if (desktop && !paused) {
    if (ruleState?.status === "loaded") {
      const nowMs = (deps?.now ?? Date.now)();
      accumulate = hasActiveLiveAccumulateRule(ruleState.rules, nowMs) ? { kind: "active_live" } : { kind: "none" };
    } else if (ruleState?.status === "failed") {
      accumulate = workerSnapshot !== null && workerSnapshot.ruleCount > 0 ? { kind: "active_live" } : { kind: "none" };
    }
  }

  return { hasDeviceKeys, openOrders, accumulate };
}
