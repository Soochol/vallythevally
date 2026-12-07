import { useCallback, useEffect, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useWindowVisible } from "../workspace/windowVisibility";
import { openOrderFor } from "./openOrder";
import { PortfolioView } from "./PortfolioView";
import { quoteLease, useConnections, usePortfolioAccounts } from "./usePortfolio";

export function PortfolioWindow({ id }: { id: WindowId }) {
  const visible = useWindowVisible();
  const snapshot = usePortfolioAccounts();
  const connections = useConnections(snapshot.accounts);
  const codes = useMemo(() => [...new Set(snapshot.accounts.flatMap((view) => (view.balance === null ? [] : [...view.balance.holdings, ...view.balance.creditHoldings].map((holding) => holding.code))))].sort().join("\0"), [snapshot.accounts]);
  useEffect(() => (visible && codes !== "" ? quoteLease(codes.split("\0")) : undefined), [visible, codes]);
  const onOpen = useCallback((code: string, accountRef: string) => openOrderFor(code as SymbolCode, accountRef), []);
  return <div className="pf-root" data-window={id}><PortfolioView snapshot={snapshot} connections={connections} onOpen={onOpen} /></div>;
}
