import type { ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerSeconds } from "../../api/serverClock";
import { formatKstClockSeconds, kstDay } from "../../lib/time";
import { NXT_UNAVAILABLE } from "../../lib/venue";
import { useVenue } from "../../stores/ui";
import { formatReplayAt } from "../book-replay/ReplayStrip";
import { AFTER_HOURS_SESSION_LABEL } from "../book/afterHoursSlot";
import { FOOTER_SESSION_NAME, type FooterSession } from "./footerSession";
import { formatQuantity } from "./format";
import { type FooterView, type TotalSide, totalLabel } from "./footerView";
import type { WindowId } from "../../layout/kinds";
import { useLinkedSymbol } from "./MarketWindowGate";
import { useShownVenue } from "./useShownVenue";

function formatTotalRatio(ask: number | null, bid: number | null): string {
  if (ask === null || bid === null) return "-";
  const total = ask + bid;
  if (!(total > 0)) return "-";
  const askPct = Math.round((ask / total) * 100);
  return `${askPct}% : ${100 - askPct}%`;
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

function SessionText({ session }: { session: FooterSession }) {
  const { full, short } = FOOTER_SESSION_NAME[session];
  if (full === short) return full;
  return (
    <>
      <span className="mw-strip-session-full">{full}</span>
      <span className="mw-strip-session-short">{short}</span>
    </>
  );
}

interface FooterClockProps {
  readonly view: FooterView;
  readonly ask: number | null;
  readonly bid: number | null;
  readonly onToggle: () => void;
}

function replayRatioText(ask: number | null, bid: number | null): string {
  return ask === null || bid === null || !(bid > 0) ? "" : `매도/매수 ${(ask / bid).toFixed(2)}`;
}

export function FooterClock({ view, ask, bid, onToggle }: FooterClockProps) {
  const liveSec = useServerSeconds(false);
  if (view.kind === "replay") {
    const atText = formatReplayAt(view.at);
    const monthDay = atText.slice(0, "MM/DD".length);
    const clock = formatKstClockSeconds(view.at);
    const showDate = kstDay(view.at) !== kstDay(liveSec);
    const ratio = replayRatioText(ask, bid);
    const baseLabel = view.gap ? `자료가 끊긴 구간 ${atText}` : `복기 호가 ${atText}`;
    const title = ratio === "" ? baseLabel : `${baseLabel} · ${ratio}`;
    return (
      <time
        className="mw-strip-clock"
        dateTime={new Date(view.at * 1000).toISOString()}
        title={title}
        aria-label={title}
        data-testid="footer-clock"
        data-view="replay"
        data-second={view.at}
        data-gap={view.gap ? "" : undefined}
      >
        {showDate && <span className="mw-strip-clock-date">{`${monthDay} `}</span>}
        <ClockText clock={clock} />
      </time>
    );
  }
  const ratio = formatTotalRatio(ask, bid);
  const withRatio = (label: string): string => (ratio === "-" ? label : `${label} · 매도/매수 잔량 ${ratio}`);
  if (view.kind === "afterHours") {
    const session = AFTER_HOURS_SESSION_LABEL[view.session];
    const [lead, name] = session.split(" ");
    const label = `${session} 종가 잔량 보는 중 · 누르면 호가 총잔량`;
    return (
      <button type="button" className="mw-strip-clock" title={withRatio(label)} aria-label={label} data-testid="footer-clock" data-view="after-hours" data-session={view.session} onClick={onToggle}>
        <span className="mw-strip-clock-lead">{lead} </span>
        <span>{name}</span>
      </button>
    );
  }
  if (view.kind === "regular") {
    const label = `${FOOTER_SESSION_NAME[view.now].full} · 누르면 ${AFTER_HOURS_SESSION_LABEL[view.session]} 종가 잔량`;
    return (
      <button type="button" className="mw-strip-clock" title={withRatio(label)} aria-label={label} data-testid="footer-clock" data-view="regular" data-session={view.now} onClick={onToggle}>
        <SessionText session={view.now} />
      </button>
    );
  }
  return (
    <span className="mw-strip-clock" title={withRatio(FOOTER_SESSION_NAME[view.now].full)} data-testid="footer-clock" data-view="regular" data-session={view.now}>
      <SessionText session={view.now} />
    </span>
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
      <div className="mw-footer-side">{left}</div>
      <FooterClock view={view} ask={ask} bid={bid} onToggle={onToggle} />
      <div className="mw-footer-side">{right}</div>
    </div>
  );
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

function SubstitutedBadge({ code }: { code: SymbolCode }) {
  const appVenue = useVenue();
  const shown = useShownVenue(code);
  if (shown === appVenue) return null;
  return <span className="mw-integrated" title={`${NXT_UNAVAILABLE}이라 통합 시세를 보입니다`}>통합</span>;
}

export function IntegratedBadge({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  return code === null ? null : <SubstitutedBadge code={code} />;
}
