import { useEffect, useMemo, useState } from "react";
import { ENGINE_READY_WAIT_MS } from "../../feed/enginePort";
import { runtimeKindOf } from "../../orders/start";
import { useOrdersStatus } from "../../session/system";
import { presenceAccountsSettling, presenceHasAccount, useKeyPresenceStore } from "../../stores/keyPresence";
import { useOrderSettings } from "../../stores/ui";
import { type AccountSettle, chooseAccount, type OrderAccountChoice } from "./orderAccount";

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

export function useOrderAccount(): OrderAccountChoice {
  const orders = useOrdersStatus();
  const saved = useOrderSettings().account;
  const direct = runtimeKindOf() === "closed";
  const presenceSettling = useKeyPresenceStore(presenceAccountsSettling);
  const presenceHoldsSaved = useKeyPresenceStore((state) => saved !== null && presenceHasAccount(state, saved));
  const ordersListSaved = orders.data?.accounts.some((account) => account.accountRef === saved) ?? false;
  const settling = direct && saved !== null && (presenceSettling || orders.isFetching || (presenceHoldsSaved && !ordersListSaved));
  const overdue = useOverdue(settling, ACCOUNT_SETTLE_LIMIT_MS);
  const settle: AccountSettle = !settling ? "settled" : overdue ? "overdue" : "settling";
  return useMemo(() => chooseAccount(orders.data, saved, settle), [orders.data, saved, settle]);
}
