import { useMemo } from "react";
import { runtimeKindOf } from "../../orders/start";
import { useOrdersStatus } from "../../session/system";
import { presenceAccountsSettling, presenceHasAccount, useKeyPresenceStore } from "../../stores/keyPresence";
import { useOrderSettings } from "../../stores/ui";
import { chooseAccount, type OrderAccountChoice } from "./orderAccount";

export function useOrderAccount(): OrderAccountChoice {
  const orders = useOrdersStatus();
  const saved = useOrderSettings().account;
  const direct = runtimeKindOf() === "closed";
  const directSettling = useKeyPresenceStore((state) => presenceAccountsSettling(state) || (saved !== null && presenceHasAccount(state, saved)));
  const settling = direct && (directSettling || orders.isFetching);
  return useMemo(() => chooseAccount(orders.data, saved, settling), [orders.data, saved, settling]);
}
