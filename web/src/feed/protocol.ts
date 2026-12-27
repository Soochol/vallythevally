import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import type { FeedCloseReason } from "../api/generated/contract/FeedCloseReason";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { FeedVenue } from "../api/generated/contract/FeedVenue";
import type { FrameKind } from "../api/generated/contract/FrameKind";
import type { SymbolCode } from "../api/generated/contract/SymbolCode";

export interface StreamRef {
  readonly channel: FeedChannel;
  readonly venue: FeedVenue;
  readonly symbol: SymbolCode;
}

export type StreamId = string;

export type QuoteTier = "watch" | "heatmap";

export interface SubscribeOptions {
  readonly tier?: QuoteTier;
}

export const streamId = (stream: StreamRef): StreamId => `${stream.channel}|${stream.venue}|${stream.symbol}`;

export type HubFrameKind = FrameKind | "cache";

export type HubFrame = Omit<FeedFrame, "kind"> & { readonly kind: HubFrameKind };

export type FeedGapCause = "socket_close" | "source_interrupted" | "snapshot_resync";

export type HubEvent =
  | { readonly type: "subscribed"; readonly stream: StreamRef }
  | { readonly type: "frame"; readonly stream: StreamRef; readonly frame: HubFrame }
  | { readonly type: "rejected"; readonly stream: StreamRef; readonly reason: FeedRejectReason }
  | { readonly type: "link"; readonly stream: StreamRef; readonly live: boolean; readonly atMs: number; readonly reason?: FeedCloseReason; readonly cause?: FeedGapCause };

export type TabMessage =
  | { readonly type: "state"; readonly visible: boolean; readonly wants: readonly StreamRef[]; readonly tiers?: Readonly<Record<StreamId, QuoteTier>>; readonly kept?: readonly StreamId[]; readonly released?: true }
  | { readonly type: "replay"; readonly stream: StreamRef }
  | { readonly type: "ticket"; readonly grant: TicketReply | null }
  | { readonly type: "bye" };

export interface TicketReply {
  readonly url: string;
  readonly ticket: string;
  readonly holder: TicketHolder;
}

export type TicketHolder = "account" | "visitor";

export type HubLinkState = "pending" | "open" | "lost";

export type WorkerMessage =
  | { readonly type: "event"; readonly event: HubEvent }
  | { readonly type: "need_ticket" }
  | { readonly type: "outdated" }
  | { readonly type: "symbol_limit"; readonly symbols: number }
  | { readonly type: "socket"; readonly state: HubLinkState };

export const TAB_HEARTBEAT_MS = 10_000;
export const TAB_SILENCE_MS = 35_000;
export const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;
export const CONNECTION_LIMIT_CLOSE_CODE = 4029;
export const CONNECTION_LIMIT_RETRY_MS = 60_000;
export const spreadDelay = (delayMs: number, random: number): number => Math.round(delayMs * (1 + random));
export const TICKET_WAIT_MS = 10_000;
export const SYMBOL_LIMIT_WAIT_MS = 1_000;
export const SOCKET_OPEN_WAIT_MS = 15_000;
export const RECENT_PRINTS = 500;
export const RECENT_PROGRAM_ROWS = 500;

export const BACKGROUND_CHANNELS: ReadonlySet<string> = new Set<FeedChannel>(["trades", "program", "brokers", "bars"]);

export const keptWhileHidden = (channel: string): boolean => BACKGROUND_CHANNELS.has(channel);
