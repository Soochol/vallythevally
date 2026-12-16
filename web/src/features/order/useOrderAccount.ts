import { useCallback, useEffect, useMemo, useState } from "react";
import { ENGINE_READY_WAIT_MS } from "../../feed/enginePort";
import { directOrdersEnabled } from "../../orders/start";
import { useOrdersStatus } from "../../session/system";
import { presenceAccountsSettling, presenceHasAccount, useKeyPresenceStore } from "../../stores/keyPresence";
import { useOrderSettings, useUiStore } from "../../stores/ui";
import { type AccountSettle, chooseAccount, isPickable, type OrderAccountChoice } from "./orderAccount";
import { releaseOrderAccountHold, useOrderAccountHold } from "./orderAccountHold";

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

type FallbackHold = "follow" | "observe" | "ignore";

function useOrderAccountChoice(fallbackHold: FallbackHold): OrderAccountChoice {
  const orders = useOrdersStatus();
  const saved = useOrderSettings().account;
  const direct = directOrdersEnabled();
  const presenceSettling = useKeyPresenceStore(presenceAccountsSettling);
  const presenceHoldsSaved = useKeyPresenceStore((state) => saved !== null && presenceHasAccount(state, saved));
  const ordersListSaved = orders.data?.accounts.some((account) => account.accountRef === saved) ?? false;
  const savedPickable = orders.data?.accounts.some((account) => account.accountRef === saved && isPickable(account)) ?? false;
  const settling = direct && saved !== null && (presenceSettling || orders.isFetching || (presenceHoldsSaved && !ordersListSaved));
  const overdue = useOverdue(settling, ACCOUNT_SETTLE_LIMIT_MS);
  const heldFallbackFor = useOrderAccountHold((state) => state.heldFallbackFor);
  const keepsFallback = fallbackHold !== "ignore" && saved !== null && heldFallbackFor === saved && (settling || savedPickable);
  const settle: AccountSettle = keepsFallback ? "keepFallback" : !settling ? "settled" : overdue ? "overdue" : "settling";
  const choice = useMemo(() => chooseAccount(orders.data, saved, settle), [orders.data, saved, settle]);
  const gaveUpWaiting = fallbackHold === "follow" && settle === "overdue" && choice.fallback === "keepSaved";
  useEffect(() => {
    if (gaveUpWaiting && saved !== null) useOrderAccountHold.getState().hold(saved);
  }, [gaveUpWaiting, saved]);
  return choice;
}

export function usePickableOrderAccount(): PickableOrderAccount {
  const choice = useOrderAccountChoice("follow");
  const pick = useCallback((accountRef: string) => {
    releaseOrderAccountHold();
    const ui = useUiStore.getState();
    ui.setOrderSettings({ ...ui.prefs.orderSettings, account: accountRef });
  }, []);
  return useMemo(() => ({ choice, pick }), [choice, pick]);
}

export const useOrderWindowAccount = (): OrderAccountChoice => useOrderAccountChoice("observe");

export const useOrderAccount = (): OrderAccountChoice => useOrderAccountChoice("ignore");
