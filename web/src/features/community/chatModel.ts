import type { ChatAuthorSanctionItem, ChatMessageItem, SanctionDuration } from "../../api/community";
import { KST_OFFSET_SECONDS } from "../../lib/kst";
import {
  formatClockMinute,
  isKstIsoDateTradingDay,
  type NightCalendar,
  type TradingHoursByDate,
  tradingHoursForDate,
} from "../../lib/marketSession";

const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;
const CHAT_GROUP_WINDOW_MS = 180_000;
const KOREAN_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

export interface ChatTimelineCalendar extends NightCalendar {
  readonly tradingHours: TradingHoursByDate;
}

export interface ChatDividerItem {
  readonly kind: "divider";
  readonly id: string;
  readonly variant: "date" | "market_open" | "market_close";
  readonly label: string;
}

export interface ChatGroupItem {
  readonly kind: "group";
  readonly id: string;
  readonly isMine: boolean;
  readonly accountId: string | null;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly authorLevel: number | null;
  readonly authorAttendanceDays: number | null;
  readonly activeSanction: ChatAuthorSanctionItem | null;
  readonly messages: readonly [ChatMessageItem, ...ChatMessageItem[]];
}

export type ChatTimelineItem = ChatDividerItem | ChatGroupItem;

function kstParts(ms: number): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
  readonly isoDate: string;
  readonly compactDate: string;
  readonly dayStartMs: number;
} {
  const d = new Date(ms + KST_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekday = d.getUTCDay();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  const isoDate = `${year}-${mm}-${dd}`;
  const compactDate = `${year}${mm}${dd}`;
  const dayStartMs = Date.UTC(year, month - 1, day) - KST_OFFSET_MS;
  return { year, month, day, weekday, hour, minute, isoDate, compactDate, dayStartMs };
}

export function formatDateDividerKst(ms: number): string {
  const { month, day, weekday } = kstParts(ms);
  return `${month}월 ${day}일 ${KOREAN_WEEKDAYS[weekday]}요일`;
}

export function formatChatClockKst(ms: number): string {
  const { hour, minute } = kstParts(ms);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function formatBlockedDateKst(ms: number): string {
  const { year, month, day } = kstParts(ms);
  return `${year}.${String(month).padStart(2, "0")}.${String(day).padStart(2, "0")} 차단`;
}

export function sanctionDurationLabel(duration: SanctionDuration): string {
  switch (duration) {
    case "1d":
      return "1일";
    case "7d":
      return "7일";
    case "permanent":
      return "영구";
  }
}

export function sanctionAppliedMessage(authorName: string, duration: SanctionDuration): string {
  const durationText =
    duration === "permanent" ? "영구히" : `${sanctionDurationLabel(duration)} 동안`;
  return `${authorName} 님의 활동을 ${durationText} 제한했습니다`;
}

export function buildChatTimeline(
  messages: readonly ChatMessageItem[],
  calendar: ChatTimelineCalendar,
  nowSec: number,
  currentAccountId: string | null = null,
): readonly ChatTimelineItem[] {
  if (messages.length === 0) return [];

  const sorted = [...messages].sort((a, b) => a.createdAtMs - b.createdAtMs || a.id - b.id);
  const timeline: ChatTimelineItem[] = [];
  let prevMsg: ChatMessageItem | null = null;
  let prevIsoDate: string | null = null;
  let activeGroup: {
    readonly kind: "group";
    readonly id: string;
    readonly isMine: boolean;
    readonly accountId: string | null;
    readonly authorName: string;
    readonly authorIsOperator: boolean;
    authorLevel: number | null;
    authorAttendanceDays: number | null;
    activeSanction: ChatAuthorSanctionItem | null;
    readonly messages: [ChatMessageItem, ...ChatMessageItem[]];
  } | null = null;

  for (const msg of sorted) {
    const parts = kstParts(msg.createdAtMs);
    let brokeByDivider = false;

    if (prevIsoDate !== parts.isoDate) {
      timeline.push({
        kind: "divider",
        id: `date-${parts.isoDate}`,
        variant: "date",
        label: formatDateDividerKst(msg.createdAtMs),
      });
      brokeByDivider = true;
    } else if (prevMsg !== null && isKstIsoDateTradingDay(parts.isoDate, nowSec, calendar)) {
      const hours = tradingHoursForDate(parts.compactDate, calendar.tradingHours);
      const openMs = parts.dayStartMs + hours.openMinute * 60_000;
      const closeMs = parts.dayStartMs + hours.closeMinute * 60_000;
      if (prevMsg.createdAtMs < openMs && msg.createdAtMs >= openMs) {
        timeline.push({
          kind: "divider",
          id: `open-${parts.isoDate}-${msg.id}`,
          variant: "market_open",
          label: `${formatClockMinute(hours.openMinute)} 정규장 시작`,
        });
        brokeByDivider = true;
      }
      if (prevMsg.createdAtMs < closeMs && msg.createdAtMs >= closeMs) {
        timeline.push({
          kind: "divider",
          id: `close-${parts.isoDate}-${msg.id}`,
          variant: "market_close",
          label: `${formatClockMinute(hours.closeMinute)} 정규장 마감`,
        });
        brokeByDivider = true;
      }
    }

    const isMine = msg.isMine || (currentAccountId !== null && msg.accountId === currentAccountId);
    const canJoin =
      !brokeByDivider &&
      activeGroup !== null &&
      prevMsg !== null &&
      prevMsg.accountId !== null &&
      prevMsg.accountId === msg.accountId &&
      msg.createdAtMs - prevMsg.createdAtMs <= CHAT_GROUP_WINDOW_MS;

    const hideLevel = msg.authorIsOperator || msg.accountId === null;
    const msgLevel = hideLevel ? null : (msg.authorLevel ?? null);
    const msgAttendanceDays = hideLevel ? null : (msg.authorAttendanceDays ?? null);

    if (canJoin && activeGroup !== null) {
      activeGroup.messages.push(msg);
      if (msg.authorSanction !== undefined) {
        activeGroup.activeSanction = msg.authorSanction;
      }
      if (msgLevel !== null) {
        activeGroup.authorLevel = msgLevel;
      }
      if (msgAttendanceDays !== null) {
        activeGroup.authorAttendanceDays = msgAttendanceDays;
      }
    } else {
      activeGroup = {
        kind: "group",
        id: `grp-${msg.id}`,
        isMine,
        accountId: msg.accountId,
        authorName: msg.authorName,
        authorIsOperator: msg.authorIsOperator,
        authorLevel: msgLevel,
        authorAttendanceDays: msgAttendanceDays,
        activeSanction: msg.authorSanction ?? null,
        messages: [msg],
      };
      timeline.push(activeGroup);
    }

    prevMsg = msg;
    prevIsoDate = parts.isoDate;
  }

  return timeline;
}
