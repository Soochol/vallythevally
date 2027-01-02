import type { ReactNode } from "react";
import { useVenue } from "../../stores/ui";
import { REPLAY_VENUE_TITLE } from "../../lib/venue";
import { formatReplayAt, REPLAY_ARCHIVE_TITLE, REPLAY_LIVE_TEXT, type ReplayStripView } from "../book-replay/ReplayStrip";
import { CheckCircleIcon, ClockIcon, CloseIcon, InfoIcon, WarningIcon } from "../../ui/icons";
import type { ShownRejection } from "../../feed/shownRejection";
import { feedRejectionText, type FeedSubject } from "./feedStatus";

export type MarketStatusTone = "info" | "ok" | "error" | "warn" | "replay";

const STATUS_ICON_SIZE = 14;

function StatusToneIcon({ tone }: { readonly tone: MarketStatusTone }) {
  if (tone === "ok") return <CheckCircleIcon size={STATUS_ICON_SIZE} />;
  if (tone === "error") return <CloseIcon size={STATUS_ICON_SIZE} />;
  if (tone === "warn") return <WarningIcon size={STATUS_ICON_SIZE} />;
  if (tone === "replay") return <ClockIcon size={STATUS_ICON_SIZE} />;
  return <InfoIcon size={STATUS_ICON_SIZE} />;
}

export function MarketStatusSlot({ testId, children }: { readonly testId: string; readonly children?: ReactNode }) {
  return (
    <div className="mw-status-slot" data-testid={testId}>
      {children}
    </div>
  );
}

interface StatusLineProps {
  readonly tone: MarketStatusTone;
  readonly text: string | null;
  readonly testId?: string;
  readonly kind?: string;
  readonly isPrivate?: boolean;
  readonly venueScope?: string;
  readonly children?: ReactNode;
}

export function MarketStatusLine({ tone, text, testId, kind, venueScope, isPrivate = false, children }: StatusLineProps) {
  return (
    <div className="mw-status" role="status" data-testid={testId} data-tone={tone} data-kind={kind} data-venue-scope={venueScope} data-private={isPrivate ? "omit" : undefined}>
      <span className="mw-status-icon" aria-hidden="true"><StatusToneIcon tone={tone} /></span>
      {text !== null && <span className="mw-status-text">{text}</span>}
      {children}
    </div>
  );
}

export function FeedRejectionLine({ rejection, subject = "호가" }: { readonly rejection: ShownRejection; readonly subject?: FeedSubject }) {
  return <MarketStatusLine testId="feed-rejected" tone="warn" text={feedRejectionText(rejection, subject)} />;
}

export function QuoteLateLine({ secs }: { readonly secs: number }) {
  return <MarketStatusLine testId="quote-late" tone="warn" text={`호가 ${secs}초 늦음`} />;
}

export function ReplayStatusLine({
  view,
  subject = "호가",
  showVenueBadge = true,
  showTime = true,
  trailing,
}: {
  readonly view: ReplayStripView;
  readonly subject?: string;
  readonly showVenueBadge?: boolean;
  readonly showTime?: boolean;
  readonly trailing?: ReactNode;
}) {
  const integratedBadge = useVenue() !== "combined" && showVenueBadge ? (
    <span className="mw-integrated mw-replay-venue" data-testid="replay-venue" title={REPLAY_VENUE_TITLE}>
      통합
    </span>
  ) : null;
  if (view.kind === "past") {
    const isArchive = view.venueScope === "krx_archive";
    const badge = isArchive ? (
      <span className="mw-replay-archive" data-testid="replay-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
        KRX 단독
      </span>
    ) : integratedBadge;
    if (!showTime && badge === null && trailing == null) return null;
    return (
      <MarketStatusLine
        testId="replay-strip"
        kind="past"
        tone="replay"
        venueScope={isArchive ? "krx_archive" : undefined}
        text={showTime ? `복기 ${subject} · ${formatReplayAt(view.at)}` : null}
      >
        {badge}
        {trailing}
      </MarketStatusLine>
    );
  }
  if (view.kind === "none") {
    return showTime ? <MarketStatusLine testId="replay-strip" kind="none" tone="warn" text={view.reason} /> : null;
  }
  const liveText = subject === "호가" ? REPLAY_LIVE_TEXT : `실시간 · 차트를 가리키면 그 시각 ${subject}`;
  return <MarketStatusLine testId="replay-strip" kind="live" tone="info" text={liveText}>{integratedBadge}{trailing}</MarketStatusLine>;
}

function ClosingBookNote({ text }: { readonly text: string }) {
  return (
    <span className="mw-status-note" data-testid="closing-book-note">
      {text}
    </span>
  );
}

interface ReplayOrClosingLineProps {
  readonly replay: ReplayStripView | null;
  readonly subject?: string;
  readonly showVenueBadge?: boolean;
  readonly showTime?: boolean;
  readonly closingNote?: string | null;
  readonly replayTrailing?: ReactNode;
}

export function ReplayOrClosingLine({
  replay,
  subject = "호가",
  showVenueBadge = true,
  showTime = true,
  closingNote = null,
  replayTrailing,
}: ReplayOrClosingLineProps) {
  if (replay !== null) {
    const note = closingNote === null ? null : <ClosingBookNote text={closingNote} />;
    const content =
      note !== null && replayTrailing !== undefined ? (
        <>
          {note}
          {replayTrailing}
        </>
      ) : (
        note ?? replayTrailing
      );
    return <ReplayStatusLine view={replay} subject={subject} showVenueBadge={showVenueBadge} showTime={showTime} trailing={content} />;
  }
  if (closingNote !== null) {
    return <MarketStatusLine testId="closing-book" tone="info" text={closingNote} />;
  }
  return null;
}

interface MarketFeedStatusBarProps {
  readonly testId: string;
  readonly rejection: ShownRejection | null;
  readonly subject: FeedSubject;
  readonly replay: ReplayStripView;
  readonly replayEnabled: boolean;
  readonly showVenueBadge?: boolean;
  readonly showReplayTime?: boolean;
  readonly lateSecs?: number | null;
  readonly liveNotice?: string | null;
  readonly closingNote?: string | null;
}

export function MarketFeedStatusBar({
  testId,
  rejection,
  subject,
  replay,
  replayEnabled,
  showVenueBadge = false,
  showReplayTime = true,
  lateSecs = null,
  liveNotice = null,
  closingNote = null,
}: MarketFeedStatusBarProps) {
  return (
    <MarketStatusSlot testId={testId}>
      {rejection !== null && replay.kind === "live" ? (
        <FeedRejectionLine rejection={rejection} subject={subject} />
      ) : lateSecs !== null && replay.kind === "live" ? (
        <QuoteLateLine secs={lateSecs} />
      ) : !replayEnabled && liveNotice !== null ? (
        <MarketStatusLine testId="replay-strip" kind="live" tone="info" text={liveNotice}>
          {closingNote === null ? null : <ClosingBookNote text={closingNote} />}
        </MarketStatusLine>
      ) : (
        <ReplayOrClosingLine
          replay={replayEnabled ? replay : null}
          subject={subject}
          showVenueBadge={showVenueBadge}
          showTime={showReplayTime}
          closingNote={closingNote}
        />
      )}
    </MarketStatusSlot>
  );
}

interface BookStatusBarProps {
  readonly rejection: ShownRejection | null;
  readonly replay: ReplayStripView;
  readonly replayEnabled: boolean;
  readonly lateSecs: number | null;
  readonly liveNotice?: string | null;
  readonly closingNote?: string | null;
}

export function BookStatusBar({ rejection, replay, replayEnabled, lateSecs, liveNotice = null, closingNote = null }: BookStatusBarProps) {
  return (
    <MarketFeedStatusBar
      testId="book-status-slot"
      rejection={rejection}
      subject="호가"
      replay={replay}
      replayEnabled={replayEnabled}
      showVenueBadge
      showReplayTime={false}
      lateSecs={lateSecs}
      liveNotice={liveNotice}
      closingNote={closingNote}
    />
  );
}
