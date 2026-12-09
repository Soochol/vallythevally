import { memo } from "react";
import { useWatchQuote } from "../../stores/watchQuote";
import { formatPercent } from "../../lib/format";
import { formatQuantity, formatWon } from "../market-window/format";
import { liveWatchPrice } from "../order/holdingSummary";
import { signedWonText, profitTone } from "../order/holdingSummary";
import { accountNumberText } from "../order/orderAccount";
import type { AccountView } from "./accounts";
import { useAgeSeconds } from "./age";
import { APP_ONLY_TEXT, type Connection, connectionText, LOCKED_ACCOUNT_TEXT, PICK_ACCOUNT_TEXT } from "./connection";
import { type FoldedHolding, priceHolding } from "./fold";

const profitRateText = (rateCenti: number | null): string => (rateCenti === null ? "-" : formatPercent(rateCenti / 100));

function ConnectionBadge({ connection, fetchedAt }: { connection: Connection; fetchedAt: number | null }) {
  return connection === "lost" ? <LostBadge fetchedAt={fetchedAt} /> : <span className="pf-badge" data-testid="portfolio-connection" data-connection={connection}>{connectionText(connection, null)}</span>;
}

function LostBadge({ fetchedAt }: { fetchedAt: number | null }) {
  const age = useAgeSeconds(fetchedAt);
  return <span className="pf-badge" data-testid="portfolio-connection" data-connection="lost">{connectionText("lost", age)}</span>;
}

function AgeText({ fetchedAt }: { fetchedAt: number | null }) {
  const age = useAgeSeconds(fetchedAt);
  return <span className="pf-age" data-testid="portfolio-age">{age === null ? "-" : `${age}초 전`}</span>;
}

export const AccountLine = memo(function AccountLine({ view, connection }: { view: AccountView; connection: Connection }) {
  const balance = view.balance;
  const guide = balance === null && (view.appOnly || view.unsupported);
  const dim = connection !== "connected" || view.failed;
  return (
    <li className="pf-account" data-testid="portfolio-account" data-ref={view.ref} data-dim={dim ? "" : undefined} data-guide={guide ? "" : undefined}>
      <span className="pf-name">
        <b>{view.alias}</b>
        <span className="pf-tag">{accountNumberText(view.brokerTag, view.tail)}</span>
      </span>
      {guide ? (
        <span className="pf-note" data-testid="portfolio-app-only">{APP_ONLY_TEXT}</span>
      ) : (
        <>
          <span className="pf-figure" data-testid="portfolio-evaluation">{balance === null ? "-" : formatWon(balance.totalEvaluation)}</span>
          <span className="pf-figure" data-tone={balance === null ? undefined : profitTone(balance.totalProfit)} data-testid="portfolio-profit">{balance === null ? "-" : signedWonText(balance.totalProfit)}</span>
          <span className="pf-figure" data-testid="portfolio-deposit">{view.deposit === null ? "-" : formatWon(view.deposit)}</span>
        </>
      )}
      <span className="pf-status">
        {guide ? null : <ConnectionBadge connection={connection} fetchedAt={view.fetchedAt} />}
        {guide ? null : <AgeText fetchedAt={view.fetchedAt} />}
      </span>
    </li>
  );
});

interface HoldingProps {
  readonly holding: FoldedHolding;
  readonly picking: boolean;
  readonly onPick: (code: string) => void;
  readonly onOpen: (code: string, accountRef: string) => void;
}

export const HoldingLine = memo(function HoldingLine({ holding, picking, onPick, onOpen }: HoldingProps) {
  const watch = useWatchQuote(holding.code);
  const priced = priceHolding(holding, liveWatchPrice(watch));
  return (
    <li className="pf-holding" data-testid="portfolio-holding" data-code={holding.code}>
      <button type="button" className="pf-holding-row" aria-expanded={picking} onClick={() => onPick(holding.code)}>
        <span className="pf-name"><b>{holding.name}</b><span className="pf-tag">{holding.code}</span></span>
        <span className="pf-figure">{formatQuantity(holding.quantity)}</span>
        <span className="pf-figure">{formatQuantity(holding.averagePrice)}</span>
        <span className="pf-figure" data-testid="portfolio-price">{formatQuantity(priced.currentPrice)}</span>
        <span className="pf-figure">{formatWon(priced.evaluation)}</span>
        <span className="pf-figure" data-tone={profitTone(priced.profit)}>{signedWonText(priced.profit)} · {profitRateText(priced.profitRateCenti)}</span>
        <span className="pf-count">{holding.owners.length}개 계좌</span>
      </button>
      {picking && (
        <ul className="pf-pick" role="menu" aria-label={PICK_ACCOUNT_TEXT} data-testid="portfolio-pick">
          {holding.owners.map((owner) =>
            owner.appOnly ? (
              <li key={owner.ref} className="pf-pick-locked" data-testid="portfolio-pick-locked">{owner.alias} · {LOCKED_ACCOUNT_TEXT}</li>
            ) : (
              <li key={owner.ref}>
                <button type="button" role="menuitem" className="pf-pick-item" data-testid="portfolio-pick-item" data-ref={owner.ref} onClick={() => onOpen(holding.code, owner.ref)}>
                  {owner.alias} · {formatQuantity(owner.quantity)}주
                </button>
              </li>
            ),
          )}
        </ul>
      )}
    </li>
  );
});
