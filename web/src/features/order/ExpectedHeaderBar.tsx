import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { direction as toneOf, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import { formatCountdown, type ViExpectedPoint, type ViViewState } from "../../stores/viSession";
import { ExpectedInlineSpark } from "../expected-history/ExpectedChart";
import { ExpectedHistoryPanel } from "../expected-history/ExpectedHistoryPanel";
import {
  expectedMarketLabel,
  latestExpectedOf,
  resolveActiveExpectedSession,
  resolveExpectedTimer,
  resolveViTimer,
  spokenCountdown,
  trapAlertLabel,
  viDirectionBadgeLabel,
  viDirectionTinyLabel,
} from "../expected-history/model";
import type { ExpectedEndedControl, ExpectedHeaderPanelControl } from "../expected-history/useExpectedPanel";
import type { EndedSessionSnapshot } from "../expected-history/useExpectedSessionLatch";
import { CloseIcon } from "../icons";

const INLINE_W = 72;
const INLINE_H = 18;
const STANDALONE_CARD_W = 264;
const VIEWPORT_GAP = 8;

function buildAriaLabel({
  fullLabel,
  spokenTime,
  latest,
  rate,
  trap,
}: {
  readonly fullLabel: string;
  readonly spokenTime: string;
  readonly latest: ViExpectedPoint | null;
  readonly rate: number | null;
  readonly trap: string | null;
}): string {
  const parts = [fullLabel, spokenTime];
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
    const timer = resolveViTimer(viState.elapsedSec, viState.remainingSec);
    return (
      <span
        className="od-replay-chip"
        data-testid="order-replay-auction-chip"
        data-tone={tone}
        aria-label={`${fullLabel} ${timer.spoken}`}
      >
        <span className="od-xbar-lbl-full">{viDirectionBadgeLabel(viState.trigger.direction)}</span>
        <span className="od-xbar-lbl-short">{viDirectionTinyLabel(viState.trigger.direction)}</span>
        <span
          className="od-xbar-timer"
          data-late={timer.late ? "" : undefined}
          data-overtime={timer.overtime ? "" : undefined}
        >
          {timer.shortText}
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

export function ExpectedEndedChip({
  ended,
  expanded,
  onToggle,
}: {
  readonly ended: EndedSessionSnapshot;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const { outcomePrice, session } = ended;
  const label =
    outcomePrice !== null
      ? `직전 ${session.fullLabel} 종료 · ${session.outcomeLabel} ${formatPrice(outcomePrice, false)}원 결과 보기`
      : `직전 ${session.fullLabel} 종료 결과 보기`;
  return (
    <button
      type="button"
      className="xh-ended-chip"
      data-testid="expected-ended-chip"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      결과
    </button>
  );
}

type EndedHeaderProps = {
  readonly ended: EndedSessionSnapshot;
  readonly control: ExpectedEndedControl;
} & (
  | ({ readonly variant: "order" } & OrderExplorerControl)
  | { readonly variant: "book" }
);

export function ExpectedEndedHeaderBar(props: EndedHeaderProps) {
  const { ended, control, variant } = props;
  const { session, previousClose, outcomePrice } = ended;
  const { latest, sparkDirection } = latestExpectedOf(session, previousClose);
  const diff = outcomePrice !== null && latest !== null ? outcomePrice - latest.price : null;
  const outcomeTone =
    outcomePrice !== null && previousClose !== null && previousClose > 0
      ? toneOf(outcomePrice - previousClose)
      : "flat";
  const headClass = variant === "order" ? "od-colhead od-xhead" : "mw-lhead od-xhead";
  const explorerTrail = props.variant === "order" ? (
    <ExplorerTrailButton
      explorerOn={props.explorerOn}
      explorerUnavailable={props.explorerUnavailable}
      explorerTitle={props.explorerTitle}
      onToggleExplorer={props.onToggleExplorer}
    />
  ) : null;

  const ariaParts = [`${session.fullLabel} 종료`];
  if (outcomePrice !== null) {
    ariaParts.push(`${session.outcomeLabel} ${formatPrice(outcomePrice, false)}원`);
  }
  if (diff !== null) {
    ariaParts.push(`예상 대비 ${diff > 0 ? "+" : ""}${formatPrice(diff, false)}원`);
  } else if (latest !== null) {
    ariaParts.push(`최종 예상 ${formatPrice(latest.price, false)}원`);
  }

  return (
    <div
      className={headClass}
      data-testid="order-expected-ended"
      data-kind={session.kind}
      data-ended=""
    >
      <button
        type="button"
        className="od-xhead-main"
        aria-haspopup="dialog"
        aria-expanded={control.expanded}
        aria-label={ariaParts.join(", ")}
        onClick={control.onToggle}
      >
        <span className="ui-badge od-xbar-badge" data-tone="neutral">
          종료
        </span>
        <span className="od-xbar-latest" data-testid="order-expected-outcome">
          {outcomePrice !== null ? (
            <>
              <span className="xh-ended-lbl">{session.outcomeLabel}</span>
              <b data-tone={outcomeTone}>{formatPrice(outcomePrice, false)}</b>
              {diff !== null && (
                <small className="xh-ended-diff" data-tone={toneOf(diff)}>
                  예상 대비 {diff > 0 ? "+" : ""}
                  {formatPrice(diff, false)}
                </small>
              )}
            </>
          ) : latest !== null ? (
            <>
              <span className="xh-ended-lbl">예상</span>
              <b>{formatPrice(latest.price, false)}</b>
            </>
          ) : (
            <span className="xh-ended-lbl">{session.badgeShort}</span>
          )}
        </span>
        <ExpectedInlineSpark
          series={session.expectedSeries}
          direction={sparkDirection}
          width={INLINE_W}
          height={INLINE_H}
          className="od-vi-spark od-xbar-spark"
          ended
        />
      </button>
      <button
        type="button"
        className="xh-icon-btn xh-ended-fold"
        data-testid="expected-ended-fold"
        aria-label="종료 결과 접기"
        title="칩으로 접기"
        onClick={control.onFoldToChip}
      >
        <CloseIcon size={12} />
      </button>
      {explorerTrail}
    </div>
  );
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
      const left = Math.max(VIEWPORT_GAP, Math.min(rect.left, window.innerWidth - STANDALONE_CARD_W - VIEWPORT_GAP));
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
  const hideTrapBadge = panelControl ? panelControl.hideTrapBadge : false;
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
  const timer = resolveExpectedTimer(session);
  const isVi = session.kind === "vi";
  const dir = isVi ? (session.direction ?? "unknown") : "auction";
  const trap = isVi && session.trapAlert !== null ? trapAlertLabel(session.direction, session.trapAlert) : null;
  const ariaLabel = buildAriaLabel({
    fullLabel: session.fullLabel,
    spokenTime: timer.spoken,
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
            data-late={timer.late ? "" : undefined}
            data-overtime={timer.overtime ? "" : undefined}
          >
            {timer.overtime ? (
              <>
                <span className="od-xbar-wait-full">{timer.fullText}</span>
                <span className="od-xbar-wait-short">{timer.shortText}</span>
              </>
            ) : (
              timer.fullText
            )}
          </span>
          {trap !== null && !hideTrapBadge && (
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
