import type { ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerSeconds } from "../../api/serverClock";
import { formatKstClockSeconds } from "../../lib/time";
import { NXT_UNAVAILABLE } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import { useLiveGate } from "../workspace/windowVisibility";
import { AFTER_HOURS_SESSION_LABEL } from "../book/afterHoursSlot";
import { formatQuantity } from "./format";
import { type FooterView, type TotalSide, totalLabel } from "./footerView";
import { ratioSplit } from "./ladder";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { useLinkedSymbol } from "./MarketWindowGate";
import { useShownVenue } from "./useShownVenue";

function formatTotalRatio(ask: number | null, bid: number | null): string {
  if (ask === null || bid === null) return "-";
  const total = ask + bid;
  if (!(total > 0)) return "-";
  const askPct = Math.round((ask / total) * 100);
  return `${askPct}% : ${100 - askPct}%`;
}

export function FooterRatioBar({ ask, bid }: { ask: number | null; bid: number | null }) {
  const split = ask !== null && bid !== null && ask + bid > 0 ? ratioSplit(bid, ask) : null;
  return (
    <div className="mw-strip-ratio" data-empty={split === null ? "" : undefined} aria-hidden="true">
      {split !== null && <i className="mw-strip-ratio-ask" style={{ width: `${split.sell}%` }} />}
      {split !== null && <i className="mw-strip-ratio-bid" style={{ width: `${split.buy}%` }} />}
    </div>
  );
}

const MINUTE_TEXT_LENGTH = "HH:MM".length;

function ClockText({ clock }: { clock: string }) {
  return (
    <>
      <span>{clock.slice(0, MINUTE_TEXT_LENGTH)}</span>
      <span className="mw-strip-clock-sec">{clock.slice(MINUTE_TEXT_LENGTH)}</span>
    </>
  );
}

interface FooterClockProps {
  readonly view: FooterView;
  readonly ask: number | null;
  readonly bid: number | null;
  readonly onToggle: () => void;
}

export function replayRatioText(ask: number | null, bid: number | null): string {
  return ask === null || bid === null || !(bid > 0) ? "" : `매도/매수 ${(ask / bid).toFixed(2)}`;
}

export function FooterClock({ view, ask, bid, onToggle }: FooterClockProps) {
  const liveSec = useServerSeconds(useLiveGate(view.kind !== "replay"));
  if (view.kind === "replay") {
    return <span className="mw-strip-clock" data-testid="footer-ratio" data-view="replay">{replayRatioText(ask, bid)}</span>;
  }
  const clock = formatKstClockSeconds(liveSec);
  const ratio = formatTotalRatio(ask, bid);
  const withRatio = (label: string): string => (ratio === "-" ? label : `${label} · 매도/매수 잔량 ${ratio}`);
  if (view.kind === "afterHours") {
    const session = AFTER_HOURS_SESSION_LABEL[view.session];
    const [lead, name] = session.split(" ");
    const label = `${session} 종가 잔량 보는 중 · 누르면 정규장 총잔량`;
    return (
      <button type="button" className="mw-strip-clock" title={withRatio(label)} aria-label={label} data-testid="footer-clock" data-view="after-hours" data-session={view.session} onClick={onToggle}>
        <span className="mw-strip-clock-lead">{lead} </span>
        <span>{name}</span>
      </button>
    );
  }
  const dateTime = new Date(liveSec * 1000).toISOString();
  if (view.kind === "clock") {
    const label = `서버 시각 ${clock} · 누르면 ${AFTER_HOURS_SESSION_LABEL[view.session]} 종가 잔량`;
    return (
      <button type="button" className="mw-strip-clock" title={withRatio(label)} aria-label={label} data-testid="footer-clock" data-view="clock" onClick={onToggle}>
        <time dateTime={dateTime}><ClockText clock={clock} /></time>
      </button>
    );
  }
  const label = `서버 시각 ${clock}`;
  return (
    <time className="mw-strip-clock" dateTime={dateTime} title={withRatio(label)} aria-label={withRatio(label)} data-testid="footer-clock" data-view="clock">
      <ClockText clock={clock} />
    </time>
  );
}

interface LadderFooterProps {
  readonly view: FooterView;
  readonly ask: number | null;
  readonly bid: number | null;
  readonly onToggle: () => void;
  readonly left: ReactNode;
  readonly right: ReactNode;
  readonly className?: string;
  readonly testId?: string;
}

export function LadderFooter({ view, ask, bid, onToggle, left, right, className, testId }: LadderFooterProps) {
  return (
    <div className={className ? `mw-footer ${className}` : "mw-footer"} data-testid={testId}>
      <FooterRatioBar ask={ask} bid={bid} />
      <div className="mw-footer-side">{left}</div>
      <FooterClock view={view} ask={ask} bid={bid} onToggle={onToggle} />
      <div className="mw-footer-side">{right}</div>
    </div>
  );
}

export function RatioBar({ buy, sell, sellFirst, label }: { buy: number; sell: number; sellFirst?: boolean; label: string }) {
  const split = ratioSplit(buy, sell);
  const sellPart = <i key="sell" className="mw-ratio-sell" style={{ transform: `scaleX(${split.sell / 100})` }} />;
  const buyPart = <i key="buy" className="mw-ratio-buy" style={{ transform: `scaleX(${split.buy / 100})` }} />;
  return <div className="mw-ratio" role="img" aria-label={label} title={label}>{sellFirst ? [sellPart, buyPart] : [buyPart, sellPart]}</div>;
}

interface TotalFigureProps {
  readonly testId: string;
  readonly side: TotalSide;
  readonly view: FooterView;
  readonly value: number | null;
  readonly description: string | null;
}

export function TotalFigure({ testId, side, view, value, description }: TotalFigureProps) {
  return (
    <b
      role="img"
      aria-label={totalLabel(side, view, value)}
      data-testid={testId}
      className={side === "ask" ? "mw-down" : "mw-up"}
      data-source={view.kind === "afterHours" ? "after-hours" : "regular"}
      title={description ?? (value === null ? undefined : formatQuantity(value))}
    >
      {value === null ? "-" : formatQuantity(value)}
    </b>
  );
}

import { Segmented as UiSegmented } from "../ui/Segmented";

export interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly detail?: string;
  readonly ariaLabel?: string;
  readonly testId?: string;
}

export function Segmented<T extends string>({ label, options, value, disabled, className, describedBy, onChange }: { label: string; options: readonly SegmentOption<T>[]; value: T | null; disabled?: readonly T[]; className?: string; describedBy?: string; onChange(value: T): void }) {
  return (
    <UiSegmented
      label={label}
      mode="pressed"
      size="sm"
      variant="plain"
      value={value}
      className={className}
      describedBy={describedBy}
      options={options.map((option) => ({ ...option, disabled: disabled?.includes(option.value) }))}
      onChange={onChange}
    />
  );
}

const FOLLOWING_KINDS: readonly WindowKind[] = ["book", "order"];

function SubstitutedBadge({ code }: { code: SymbolCode }) {
  const appVenue = useVenue();
  const shown = useShownVenue(code);
  if (shown === appVenue) return null;
  return <span className="mw-integrated" title={`${NXT_UNAVAILABLE}이라 통합 시세를 보입니다`}>통합</span>;
}

function FollowingBadge({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  return code === null ? null : <SubstitutedBadge code={code} />;
}

export function IntegratedBadge({ id, kind }: { id: WindowId; kind: WindowKind }) {
  return FOLLOWING_KINDS.includes(kind) ? <FollowingBadge id={id} /> : null;
}
