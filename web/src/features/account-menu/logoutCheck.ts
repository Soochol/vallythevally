import { useEffect, useRef, useState } from "react";
import { useAccumulateWorkerStore } from "../../accumulate-engine/workerStore";
import type { Broker } from "../../api/generated/contract/Broker";
import { accountRefOf } from "../../orders/orders";
import { ordersRuntime } from "../../orders/start";
import { fetchRules, type StoredRule } from "../../session/accumulate";
import { isBrokerDirectHere, isDesktopApp } from "../../shell";
import { presenceAccountsSettling, useKeyPresenceStore, type PresenceKey } from "../../stores/keyPresence";
import type { VaultReport } from "../../feed/enginePort";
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
  readonly fetchRules?: () => Promise<readonly StoredRule[]>;
  readonly now?: () => number;
  readonly isBrokerDirectHere?: (broker: Broker) => boolean;
}

export interface PresenceKeySummary {
  readonly vault: VaultReport;
  readonly keys: readonly PresenceKey[];
  readonly appOnlyAccounts: readonly AppOnlyAccountListing[];
}

export function hasStoredDeviceKeys(presence: PresenceKeySummary): boolean {
  if (presence.vault.type === "keys") return presence.vault.count > 0;
  if (presence.vault.type === "silent") return false;
  return presence.keys.length > 0 || presence.appOnlyAccounts.length > 0;
}

export function directOpenOrderTargets(
  presence: Pick<PresenceKeySummary, "keys">,
  directHere: (broker: Broker) => boolean = isBrokerDirectHere,
): readonly string[] {
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const key of presence.keys) {
    if (key.account === null || key.disabled || !directHere(key.broker)) continue;
    const ref = accountRefOf({ broker: key.broker, brokerAccount: key.account });
    if (seen.has(ref)) continue;
    seen.add(ref);
    targets.push(ref);
  }
  return targets;
}

export function summarizeOpenOrders(results: readonly PromiseSettledResult<number>[]): OpenOrdersNotice {
  let count = 0;
  let anyRejected = false;
  for (const result of results) {
    if (result.status === "fulfilled") count += result.value;
    else anyRejected = true;
  }
  if (anyRejected) return { kind: "failed", knownCount: count };
  return count > 0 ? { kind: "open", count } : { kind: "none" };
}

export function hasActiveLiveAccumulateRule(rules: readonly StoredRule[], nowMs: number, paused: boolean): boolean {
  return !paused && rules.some((entry) => entry.signed.rule.expiresAtMs > nowMs);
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

export function useLogoutPreflight(active: boolean, deps?: LogoutPreflightDeps): LogoutPreflight {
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
  const presence = { vault, engine, keys, appOnlyAccounts };
  const hasDeviceKeys = hasStoredDeviceKeys(presence);
  const targets = directOpenOrderTargets(presence, directHere);
  const targetSignature = targets.join("|");
  const settling = presenceAccountsSettling(presence);
  const ordersClient = (deps?.orders ?? defaultOrdersSource)();
  const hasOrdersClient = ordersClient !== null;

  const desktop = (deps?.isDesktopApp ?? isDesktopApp)();
  const paused = workerSnapshot?.paused === true;

  useEffect(() => {
    if (!active || !hasDeviceKeys || targetSignature === "" || !hasOrdersClient) {
      setAsyncOpenOrders(null);
      return;
    }
    const client = (depsRef.current?.orders ?? defaultOrdersSource)();
    if (client === null) {
      setAsyncOpenOrders(null);
      return;
    }
    let cancelled = false;
    const targetList = targetSignature.split("|");
    void Promise.allSettled(targetList.map((ref) => client.openOrders(ref).then((result) => result.orders.length))).then((results) => {
      if (cancelled) return;
      setAsyncOpenOrders({ signature: targetSignature, notice: summarizeOpenOrders(results) });
    });
    return () => {
      cancelled = true;
    };
  }, [active, hasDeviceKeys, targetSignature, hasOrdersClient]);

  useEffect(() => {
    if (!active || !desktop || paused) {
      setRuleState(null);
      return;
    }
    let cancelled = false;
    const loadRules = depsRef.current?.fetchRules ?? fetchRules;
    void loadRules().then(
      (rules) => {
        if (!cancelled) setRuleState({ status: "loaded", rules });
      },
      () => {
        if (!cancelled) setRuleState({ status: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [active, desktop, paused]);

  if (!active) {
    return { hasDeviceKeys, openOrders: { kind: "none" }, accumulate: { kind: "none" } };
  }

  let openOrders: OpenOrdersNotice;
  if (!hasDeviceKeys) {
    openOrders = { kind: "none" };
  } else if (targets.length > 0) {
    if (!hasOrdersClient) {
      openOrders = { kind: "failed", knownCount: 0 };
    } else if (asyncOpenOrders !== null && asyncOpenOrders.signature === targetSignature) {
      openOrders = asyncOpenOrders.notice;
    } else {
      openOrders = { kind: "checking" };
    }
  } else {
    openOrders = settling ? { kind: "checking" } : { kind: "failed", knownCount: 0 };
  }

  let accumulate: AccumulateNotice = { kind: "none" };
  if (desktop && !paused) {
    if (ruleState?.status === "loaded") {
      const nowMs = (deps?.now ?? Date.now)();
      accumulate = hasActiveLiveAccumulateRule(ruleState.rules, nowMs, false) ? { kind: "active_live" } : { kind: "none" };
    } else if (ruleState?.status === "failed") {
      accumulate = workerSnapshot !== null && !workerSnapshot.paused && workerSnapshot.ruleCount > 0 ? { kind: "active_live" } : { kind: "none" };
    }
  }

  return { hasDeviceKeys, openOrders, accumulate };
}
