import { useCallback, useEffect, useMemo, useState } from "react";
import { ENGINE_READY_WAIT_MS } from "../../feed/enginePort";
import { runtimeKindOf } from "../../orders/start";
import { useOrdersStatus } from "../../session/system";
import { presenceAccountsSettling, presenceHasAccount, useKeyPresenceStore } from "../../stores/keyPresence";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { type AccountSettle, chooseAccount, isPickable, type OrderAccountChoice } from "./orderAccount";

const ACCOUNT_SETTLE_SLACK_MS = 5_000;
export const ACCOUNT_SETTLE_LIMIT_MS = ENGINE_READY_WAIT_MS + ACCOUNT_SETTLE_SLACK_MS;

function useOverdue(active: boolean, limitMs: number): boolean {
  const [overdue, setOverdue] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setOverdue(true), limitMs);
    return () => {
      clearTimeout(timer);
      setOverdue(false);
    };
  }, [active, limitMs]);
  return active && overdue;
}

export interface PickableOrderAccount {
  readonly choice: OrderAccountChoice;
  readonly pick: (accountRef: string) => void;
}

export function usePickableOrderAccount(): PickableOrderAccount {
  const orders = useOrdersStatus();
  const saved = useOrderSettings().account;
  const direct = runtimeKindOf() === "closed";
  const presenceSettling = useKeyPresenceStore(presenceAccountsSettling);
  const presenceHoldsSaved = useKeyPresenceStore((state) => saved !== null && presenceHasAccount(state, saved));
  const ordersListSaved = orders.data?.accounts.some((account) => account.accountRef === saved) ?? false;
  const savedPickable = orders.data?.accounts.some((account) => account.accountRef === saved && isPickable(account)) ?? false;
  const settling = direct && saved !== null && (presenceSettling || orders.isFetching || (presenceHoldsSaved && !ordersListSaved));
  const overdue = useOverdue(settling, ACCOUNT_SETTLE_LIMIT_MS);
  const [fellBackFrom, setFellBackFrom] = useState<string | null>(null);
  useEffect(() => () => setFellBackFrom(null), [saved]);
  const keepsFallback = saved !== null && fellBackFrom === saved && (settling || savedPickable);
  const settle: AccountSettle = keepsFallback ? "keepFallback" : !settling ? "settled" : overdue ? "overdue" : "settling";
  const choice = useMemo(() => chooseAccount(orders.data, saved, settle), [orders.data, saved, settle]);
  const gaveUpWaiting = settle === "overdue" && choice.fallback === "keepSaved";
  useEffect(() => {
    if (gaveUpWaiting) setFellBackFrom(saved);
  }, [gaveUpWaiting, saved]);
  const pick = useCallback((accountRef: string) => {
    setFellBackFrom(null);
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, account: accountRef });
  }, []);
  return useMemo(() => ({ choice, pick }), [choice, pick]);
}

export const useOrderAccount = (): OrderAccountChoice => usePickableOrderAccount().choice;
