import type { ReactNode } from "react";
import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useVenue } from "../../stores/ui";
import { formatReplayAt, REPLAY_ARCHIVE_TITLE, REPLAY_LIVE_TEXT, REPLAY_VENUE_TITLE, type ReplayStripView } from "../book-replay/ReplayStrip";
import { CheckCircleIcon, ClockIcon, CloseIcon, InfoIcon, WarningIcon } from "../../ui/icons";
import { useKeylessRelay } from "../relay-limits/useKeylessRelay";
import { RELAY_DOWN_TEXT } from "../relay-limits/copy";
import { feedDownText, feedRejectionText, type FeedSubject } from "./feedStatus";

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
  readonly venueScope?: string;
  readonly children?: ReactNode;
}

export function MarketStatusLine({ tone, text, testId, kind, venueScope, children }: StatusLineProps) {
  return (
    <div className="mw-status" role="status" data-testid={testId} data-tone={tone} data-kind={kind} data-venue-scope={venueScope}>
      <span className="mw-status-icon" aria-hidden="true"><StatusToneIcon tone={tone} /></span>
      {text !== null && <span className="mw-status-text">{text}</span>}
      {children}
    </div>
  );
}

export interface LadderFeedStatus {
  readonly connected: boolean;
  readonly rejected: SubErrorCode | null;
  readonly downSince: number | null;
  readonly downReason?: FeedCloseReason | null;
}

export function hasFeedStatusAlert(feed: LadderFeedStatus | null | undefined, replayKind: ReplayStripView["kind"]): boolean {
  return feed != null && replayKind === "live" && (feed.rejected !== null || !feed.connected);
}

export function FeedStatusLine({ feed, subject = "호가" }: { readonly feed: LadderFeedStatus; readonly subject?: FeedSubject }) {
  const keyless = useKeylessRelay();
  if (feed.rejected !== null) {
    return <MarketStatusLine testId="feed-rejected" tone="warn" text={feedRejectionText(feed.rejected, subject)} />;
  }
  if (!feed.connected) {
    return <MarketStatusLine testId="feed-down" tone="warn" text={keyless && feed.downReason !== "connection_limit" ? RELAY_DOWN_TEXT : feedDownText(feed.downSince, feed.downReason)} />;
  }
  return null;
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
  const appVenue = useVenue();
  if (view.kind === "past") {
    const isArchive = view.venueScope === "krx_archive";
    const badge = isArchive ? (
      <span className="mw-replay-archive" data-testid="replay-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
        KRX 단독
      </span>
    ) : showVenueBadge && appVenue !== "combined" ? (
      <span className="mw-integrated mw-replay-venue" data-testid="replay-venue" title={REPLAY_VENUE_TITLE}>
        통합
      </span>
    ) : null;
    if (!showTime && badge === null && trailing == null) return null;
    return (
      <MarketStatusLine
        testId="replay-strip"
        kind="past"
        tone="replay"
        venueScope={isArchive ? "krx_archive" : undefined}
        text={showTime ? `수집 ${subject} · ${formatReplayAt(view.at)}` : null}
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
  return <MarketStatusLine testId="replay-strip" kind="live" tone="info" text={liveText}>{trailing}</MarketStatusLine>;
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
  readonly feed: LadderFeedStatus;
  readonly subject: FeedSubject;
  readonly replay: ReplayStripView;
  readonly replayEnabled: boolean;
  readonly showVenueBadge?: boolean;
  readonly showReplayTime?: boolean;
  readonly liveNotice?: string | null;
  readonly closingNote?: string | null;
  readonly feedClosed?: boolean;
}

export function MarketFeedStatusBar({
  testId,
  feed,
  subject,
  replay,
  replayEnabled,
  showVenueBadge = false,
  showReplayTime = true,
  liveNotice = null,
  closingNote = null,
  feedClosed = false,
}: MarketFeedStatusBarProps) {
  const linkState = useKiwoomLinkStore((s) => s.status?.state ?? null);
  const reconnecting = !feedClosed && replay.kind === "live" && linkState !== null && linkState !== "connected";
  return (
    <MarketStatusSlot testId={testId}>
      {hasFeedStatusAlert(feed, replay.kind) ? (
        <FeedStatusLine feed={feed} subject={subject} />
      ) : reconnecting ? (
        <MarketStatusLine testId="feed-down" tone="warn" text="시세 다시 잇는 중" />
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
  readonly feed: LadderFeedStatus;
  readonly replay: ReplayStripView;
  readonly replayEnabled: boolean;
  readonly liveNotice?: string | null;
  readonly closingNote?: string | null;
  readonly feedClosed?: boolean;
}

export function BookStatusBar({ feed, replay, replayEnabled, liveNotice = null, closingNote = null, feedClosed = false }: BookStatusBarProps) {
  return (
    <MarketFeedStatusBar
      testId="book-status-slot"
      feed={feed}
      subject="호가"
      replay={replay}
      replayEnabled={replayEnabled}
      showVenueBadge
      showReplayTime={false}
      liveNotice={liveNotice}
      closingNote={closingNote}
      feedClosed={feedClosed}
    />
  );
}
