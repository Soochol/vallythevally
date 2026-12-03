import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { direction as toneOf, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import { formatCountdown, type ViExpectedPoint, type ViViewState } from "../../stores/viSession";
import { ExpectedInlineSpark } from "../expected-history/ExpectedChart";
import { ExpectedHistoryPanel } from "../expected-history/ExpectedHistoryPanel";
import {
  latestExpectedOf,
  resolveActiveExpectedSession,
  spokenCountdown,
  trapAlertLabel,
  viDirectionBadgeLabel,
  viDirectionTinyLabel,
  expectedMarketLabel,
} from "../expected-history/model";
import type { ExpectedHeaderPanelControl } from "../expected-history/useExpectedPanel";

const INLINE_W = 72;
const INLINE_H = 18;
const STANDALONE_CARD_W = 264;
const VIEWPORT_GAP = 8;

function buildAriaLabel({
  fullLabel,
  remainingSec,
  latest,
  rate,
  trap,
}: {
  readonly fullLabel: string;
  readonly remainingSec: number;
  readonly latest: ViExpectedPoint | null;
  readonly rate: number | null;
  readonly trap: string | null;
}): string {
  const parts = [fullLabel, `남은 시간 ${spokenCountdown(remainingSec)}`];
  if (latest !== null) {
    const pricePart = rate !== null
      ? `예상가 ${formatPrice(latest.price, false)}원 ${formatPercent(rate)}`
      : `예상가 ${formatPrice(latest.price, false)}원`;
    parts.push(pricePart, `예상체결량 ${formatVolume(latest.qty)}주`);
  }
  if (trap !== null) parts.push(trap);
  return parts.join(", ");
}

export interface OrderExplorerControl {
  readonly explorerOn: boolean;
  readonly explorerUnavailable: boolean;
  readonly explorerTitle: string | undefined;
  readonly onToggleExplorer: () => void;
}

type Props = {
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly previousClose: number | null;
  readonly panelControl?: ExpectedHeaderPanelControl;
} & (
  | ({ readonly variant: "order" } & OrderExplorerControl)
  | { readonly variant: "book" }
);

function ExplorerTrailButton({ explorerOn, explorerUnavailable, explorerTitle, onToggleExplorer }: OrderExplorerControl) {
  return (
    <button
      type="button"
      className="od-colhead-explorer"
      data-testid="order-explorer"
      aria-pressed={explorerOn}
      disabled={explorerUnavailable}
      title={explorerTitle}
      data-short="전체"
      onClick={onToggleExplorer}
    >
      <i>전체호가</i>
    </button>
  );
}

export function ExpectedReplayChip({
  viState,
  auctionState,
}: {
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
}) {
  if (viState.kind === "active") {
    const dir = viState.trigger.direction ?? "unknown";
    const fullLabel = `${viDirectionBadgeLabel(viState.trigger.direction)} · ${expectedMarketLabel(viState.trigger.market)}`;
    const tone = dir === "up" ? "up" : dir === "down" ? "down" : "warning";
    return (
      <span
        className="od-replay-chip"
        data-testid="order-replay-auction-chip"
        data-tone={tone}
        aria-label={`${fullLabel} 남은 시간 ${spokenCountdown(viState.remainingSec)}`}
      >
        <span className="od-xbar-lbl-full">{viDirectionBadgeLabel(viState.trigger.direction)}</span>
        <span className="od-xbar-lbl-short">{viDirectionTinyLabel(viState.trigger.direction)}</span>
        <span className="od-xbar-timer" data-late={viState.remainingSec <= 15 ? "" : undefined}>
          {formatCountdown(viState.remainingSec)}
        </span>
      </span>
    );
  }
  if (auctionState.kind === "active") {
    const { auction, remainingSec } = auctionState;
    return (
      <span
        className="od-replay-chip"
        data-testid="order-replay-auction-chip"
        data-tone="warning"
        aria-label={`${auction.fullLabel} 남은 시간 ${spokenCountdown(remainingSec)}`}
      >
        <span className="od-xbar-lbl-full">{auction.shortLabel}</span>
        <span className="od-xbar-lbl-short">{auction.tinyLabel}</span>
        <span className="od-xbar-timer" data-late={remainingSec <= 15 ? "" : undefined}>
          {formatCountdown(remainingSec)}
        </span>
      </span>
    );
  }
  return null;
}

function StandaloneMiniPortal({
  anchor,
  children,
}: {
  readonly anchor: React.RefObject<HTMLButtonElement | null>;
  readonly children: React.ReactNode;
}) {
  const [pos, setPos] = useState<{ readonly top: number; readonly left: number }>({ top: 0, left: 0 });

  useLayoutEffect(() => {
    const update = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
      const left = Math.max(VIEWPORT_GAP, Math.min(rect.left, vw - STANDALONE_CARD_W - VIEWPORT_GAP));
      setPos({ top: Math.round(rect.bottom + 4), left: Math.round(left) });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [anchor]);

  return createPortal(
    <div className="xh-standalone-anchor" style={{ top: `${pos.top}px`, left: `${pos.left}px` }}>
      {children}
    </div>,
    document.body,
  );
}

export function ExpectedHeaderBar(props: Props) {
  const { viState, auctionState, previousClose, variant, panelControl } = props;
  const [standaloneOpenKey, setStandaloneOpenKey] = useState<string | null>(null);
  const mainRef = useRef<HTMLButtonElement>(null);

  const session = resolveActiveExpectedSession(viState, auctionState);
  const activeKey = session?.sessionKey ?? null;

  useEffect(() => {
    if (standaloneOpenKey !== null && standaloneOpenKey !== activeKey) {
      setStandaloneOpenKey(null);
    }
  }, [activeKey, standaloneOpenKey]);

  if (session === null) return null;

  const standaloneOpen = panelControl === undefined && activeKey !== null && standaloneOpenKey === activeKey;
  const expanded = panelControl ? panelControl.expanded : standaloneOpen;
  const docked = panelControl ? panelControl.docked : false;
  const usesMiniCard = panelControl ? panelControl.usesMiniCard : true;
  const handleToggle = panelControl
    ? panelControl.onToggle
    : () => setStandaloneOpenKey((prev) => (prev === activeKey ? null : activeKey));

  const headClass = variant === "order" ? "od-colhead od-xhead" : "mw-lhead od-xhead";
  const explorerTrail = props.variant === "order" ? (
    <ExplorerTrailButton
      explorerOn={props.explorerOn}
      explorerUnavailable={props.explorerUnavailable}
      explorerTitle={props.explorerTitle}
      onToggleExplorer={props.onToggleExplorer}
    />
  ) : null;

  const { latest, rate, sparkDirection } = latestExpectedOf(session, previousClose);
  const isVi = session.kind === "vi";
  const dir = isVi ? (session.direction ?? "unknown") : "auction";
  const trap = isVi && session.trapAlert !== null ? trapAlertLabel(session.direction, session.trapAlert) : null;
  const ariaLabel = buildAriaLabel({
    fullLabel: session.fullLabel,
    remainingSec: session.remainingSec,
    latest,
    rate,
    trap,
  });

  return (
    <>
      <div
        className={headClass}
        data-testid={isVi ? "order-vi-top" : "order-auction-top"}
        data-kind={session.kind}
        data-direction={isVi ? dir : undefined}
        data-auction-kind={isVi ? undefined : session.auctionKind}
        data-trap={trap !== null ? "" : undefined}
        data-docked={docked ? "" : undefined}
      >
        <button
          ref={mainRef}
          type="button"
          className="od-xhead-main"
          aria-haspopup={usesMiniCard ? "dialog" : undefined}
          aria-expanded={expanded}
          aria-label={ariaLabel}
          onClick={handleToggle}
        >
          <span
            className="ui-badge od-xbar-badge"
            data-testid={isVi ? "order-vi-badge" : undefined}
            data-direction={dir}
            data-tone={session.tone}
          >
            <span className="od-xbar-lbl-full">
              {session.badgeFull}
              {isVi && <span className="od-xbar-mkt"> · {session.badgeMarket}</span>}
            </span>
            <span className="od-xbar-lbl-short">{session.badgeShort}</span>
          </span>
          <span
            className="od-xbar-timer"
            data-testid={isVi ? "order-vi-countdown" : "order-auction-countdown"}
            data-late={session.remainingSec <= 15 ? "" : undefined}
          >
            {formatCountdown(session.remainingSec)}
          </span>
          {trap !== null && (
            <span className="od-xbar-trap" data-testid="order-vi-trap" role="alert">
              {trap}
            </span>
          )}
          {latest !== null && (
            <span
              className="od-xbar-latest"
              data-testid={isVi ? "order-vi-expected-latest" : "order-auction-expected-latest"}
            >
              <b data-tone={rate === null ? "flat" : toneOf(rate)}>{formatPrice(latest.price, false)}</b>
              {rate !== null && <span className="od-xbar-rate" data-tone={toneOf(rate)}>{formatPercent(rate)}</span>}
              <small className="od-xbar-qty">{formatVolume(latest.qty)}주</small>
            </span>
          )}
          {!docked && (
            <ExpectedInlineSpark
              series={session.expectedSeries}
              direction={sparkDirection}
              width={INLINE_W}
              height={INLINE_H}
              className="od-vi-spark od-xbar-spark"
              testId={isVi ? "order-vi-sparkline" : "order-auction-sparkline"}
            />
          )}
        </button>
        {explorerTrail}
      </div>
      {standaloneOpen && (
        <StandaloneMiniPortal anchor={mainRef}>
          <ExpectedHistoryPanel
            mode="mini"
            session={session}
            previousClose={previousClose}
            onClose={() => setStandaloneOpenKey(null)}
          />
        </StandaloneMiniPortal>
      )}
    </>
  );
}
