import { useCallback, useMemo, useState } from "react";
import { EmptyState, Skeleton } from "../overlay/State";
import { signedWonText, profitTone } from "../order/holdingSummary";
import { formatWon } from "../market-window/format";
import type { PortfolioSnapshot } from "./accounts";
import { type Connection, LOAD_FAILED_TEXT, NO_ACCOUNTS_TEXT } from "./connection";
import { foldHoldings, totalsOf } from "./fold";
import { AccountLine, HoldingLine } from "./PortfolioRows";
import "./portfolio.css";

interface Props {
  readonly snapshot: PortfolioSnapshot;
  readonly connections: Readonly<Record<string, Connection>>;
  readonly onOpen: (code: string, accountRef: string) => void;
}

export function PortfolioView({ snapshot, connections, onOpen }: Props) {
  const { accounts, phase } = snapshot;
  const holdings = useMemo(() => foldHoldings(accounts), [accounts]);
  const totals = useMemo(() => totalsOf(accounts), [accounts]);
  const [picking, setPicking] = useState<string | null>(null);
  const pick = useCallback((code: string) => setPicking((now) => (now === code ? null : code)), []);
  const open = useCallback(
    (code: string, accountRef: string) => {
      setPicking(null);
      onOpen(code, accountRef);
    },
    [onOpen],
  );
  const single = useCallback(
    (code: string) => {
      const owners = holdings.find((holding) => holding.code === code)?.owners ?? [];
      const only = owners.length === 1 && !owners[0]!.appOnly ? owners[0]! : null;
      if (only !== null) open(code, only.ref);
      else pick(code);
    },
    [holdings, open, pick],
  );
  if (phase === "loading") return <Skeleton />;
  if (accounts.length === 0) return <EmptyState title={phase === "failed" ? LOAD_FAILED_TEXT : NO_ACCOUNTS_TEXT} />;
  return (
    <div className="pf-window" data-testid="portfolio-window">
      <section className="pf-section" aria-label="계좌">
        <div className="pf-head pf-account">
          <span className="pf-name">계좌 {accounts.length}개</span>
          <span className="pf-figure" data-testid="portfolio-total-evaluation">{formatWon(totals.evaluation)}</span>
          <span className="pf-figure" data-tone={profitTone(totals.profit)} data-testid="portfolio-total-profit">{signedWonText(totals.profit)}</span>
          <span className="pf-figure" data-testid="portfolio-total-deposit">{formatWon(totals.deposit)}</span>
          <span className="pf-status" />
        </div>
        <ul className="pf-list">
          {accounts.map((view) => (
            <AccountLine key={view.ref} view={view} connection={connections[view.ref] ?? "lost"} />
          ))}
        </ul>
      </section>
      <section className="pf-section pf-holdings" aria-label="보유 종목">
        <ul className="pf-list">
          {holdings.map((holding) => (
            <HoldingLine key={holding.code} holding={holding} picking={picking === holding.code} onPick={single} onOpen={open} />
          ))}
        </ul>
      </section>
    </div>
  );
}
