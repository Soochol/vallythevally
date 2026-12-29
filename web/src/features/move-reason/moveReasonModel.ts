import type { MoveReasonDetail } from "../../api/generated/MoveReasonDetail";
import type { KstDate } from "../../api/generated/KstDate";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { MoveReasonHistoryMove } from "../../api/generated/MoveReasonHistoryMove";
import type { MoveReasonPrimary } from "../../api/generated/MoveReasonPrimary";
import type { MoveReasons } from "../../api/generated/MoveReasons";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPercent } from "../../lib/format";
import { parseKstDate } from "../../lib/kstDate";
import { formatNewsTime } from "../news/newsModel";

type ThemeDetail = Extract<MoveReasonDetail, { kind: "theme" }>;

export interface MoveReasonRow {
  readonly key: string;
  readonly label: string;
  readonly message: string;
  readonly source: string;
  readonly peers: readonly { readonly name: string; readonly change: string; readonly up: boolean }[];
  readonly since: string;
}

export interface MoveReasonCard {
  readonly direction: MoveReasonDirection;
  readonly rows: readonly MoveReasonRow[];
}

export type ShownReasons =
  | { readonly kind: "found"; readonly card: MoveReasonCard }
  | { readonly kind: "none" | "waiting" | "failed" };

export interface MoveReasonHistoryLine {
  readonly date: KstDate;
  readonly label: string;
  readonly direction: MoveReasonDirection;
  readonly peak: string;
  readonly message: string;
}

export type MoveReasonPrimaryLine =
  | { readonly kind: "news"; readonly text: string; readonly press: string | null }
  | { readonly kind: "theme"; readonly text: string };

const MOVED: Record<MoveReasonDirection, string> = { up: "상승", down: "하락" };
export const MOVE_REASON_NAME = "왜 움직였지?";
export const MOVE_REASON_LIST_TITLE: Readonly<Record<MoveReasonDirection, string>> = { up: "오른 이유", down: "내린 이유" };
const WENT: Record<MoveReasonDirection, string> = { up: "오름", down: "내림" };
const THEME_LABEL: Record<ThemeDetail["source"], string> = { recommended: "추천 테마", kiwoom: "테마" };

const KST_OFFSET_SECS = 9 * 3600;

function kstDate(at: UnixSeconds): string {
  return new Date((at + KST_OFFSET_SECS) * 1000).toISOString().slice(0, 10);
}

function kstClock(at: UnixSeconds): string {
  const secs = (((at + KST_OFFSET_SECS) % 86_400) + 86_400) % 86_400;
  const hours = Math.floor(secs / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatMoveReasonSince(since: UnixSeconds): string {
  return `${kstClock(since)}부터`;
}

export function formatThemeMoveLabel(themeName: string, direction: MoveReasonDirection): string {
  return `${themeName} 동반 ${MOVED[direction]}`;
}

export function formatNewsReason(reason: string, themeName?: string): string {
  if (!themeName) return reason;
  const subject = /\(([^()]+)\)$/.exec(themeName)?.[1] ?? themeName;
  return `${subject} 테마 · ${reason}`;
}

export function formatArticleTime(articleTime: string, articleDate: string | undefined, since: UnixSeconds): string {
  const time = formatNewsTime(articleTime);
  if (articleDate === undefined || articleDate === kstDate(since)) return time;
  const [, month, day] = articleDate.split("-");
  return `${Number(month)}/${Number(day)} ${time}`;
}

export function formatMoveReasonPrimary(primary: MoveReasonPrimary, direction: MoveReasonDirection): MoveReasonPrimaryLine {
  if (primary.kind === "news") {
    return { kind: "news", text: formatNewsReason(primary.reason, primary.themeName), press: primary.press.trim() || null };
  }
  return { kind: "theme", text: formatThemeMoveLabel(primary.themeName, direction) };
}

function row(detail: MoveReasonDetail, direction: MoveReasonDirection, since: UnixSeconds, index: number): MoveReasonRow {
  const sinceText = formatMoveReasonSince(since);
  if (detail.kind === "news") {
    return {
      key: `news-${index}`,
      label: "뉴스",
      message: formatNewsReason(detail.reason, detail.themeName),
      source: [detail.press, formatArticleTime(detail.articleTime, detail.articleDate, since)].filter(Boolean).join(" ") + (detail.title ? ` · ${detail.title}` : ""),
      peers: [],
      since: sinceText,
    };
  }
  return {
    key: `theme-${detail.source}-${index}`,
    label: THEME_LABEL[detail.source],
    message: `${detail.themeName} ${detail.memberCount}종목 중 ${detail.sameDirectionCount}종목 ${MOVED[direction]}`,
    source: `테마 평균 ${formatPercent(detail.averageChangePct)}`,
    peers: detail.peers.map((peer) => ({ name: peer.name, change: formatPercent(peer.changePct), up: peer.changePct > 0 })),
    since: sinceText,
  };
}

export function moveReasonCard(reasons: MoveReasons): MoveReasonCard | null {
  const direction = reasons.direction;
  if (direction === null || reasons.items.length === 0) return null;
  return {
    direction,
    rows: reasons.items.map((item, index) => row(item.detail, direction, item.since, index)),
  };
}

export function dominantMove(day: MoveReasonHistoryDay): MoveReasonHistoryMove | null {
  const [largest] = day.moves.toSorted(
    (a, b) => Math.abs(b.peakChangePct) - Math.abs(a.peakChangePct) || Number(b.direction === "up") - Number(a.direction === "up"),
  );
  return largest ?? null;
}

export function moveReasonDayCard(day: MoveReasonHistoryDay): MoveReasonCard | null {
  const move = dominantMove(day);
  if (move === null || move.reasons.length === 0) return null;
  const { direction } = move;
  return {
    direction,
    rows: move.reasons.map((item, index) => row(item.detail, direction, item.since, index)),
  };
}

export function moveReasonDayLabel(date: KstDate, today: KstDate): string {
  const parts = parseKstDate(date);
  if (parts === null) return date;
  const day = `${parts.month}월 ${parts.day}일`;
  return parts.year === parseKstDate(today)?.year ? day : `${parts.year}년 ${day}`;
}

export function shownDayLabel(shownDate: KstDate | null, today: KstDate): string {
  return shownDate === null ? "오늘" : moveReasonDayLabel(shownDate, today);
}

export function formatDayMove(dayLabel: string, direction: MoveReasonDirection): string {
  return `${dayLabel} ${WENT[direction]}`;
}

export function moveReasonHistoryLine(day: MoveReasonHistoryDay, today: KstDate): MoveReasonHistoryLine | null {
  const move = dominantMove(day);
  const message = moveReasonDayCard(day)?.rows[0]?.message;
  if (move === null || message === undefined) return null;
  return {
    date: day.date,
    label: moveReasonDayLabel(day.date, today),
    direction: move.direction,
    peak: formatPercent(move.peakChangePct),
    message,
  };
}
