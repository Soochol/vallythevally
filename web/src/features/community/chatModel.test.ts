import { describe, expect, it } from "vitest";
import type { ChatMessageItem } from "../../api/community";
import {
  buildChatTimeline,
  type ChatTimelineCalendar,
  formatBlockedDateKst,
  formatChatClockKst,
  sanctionDurationLabel,
} from "./chatModel";
import { stripDollarPrefix } from "./SymbolChip";

const EMPTY_CALENDAR: ChatTimelineCalendar = {
  closedDays: [],
  openOverrides: [],
  marketClosedToday: null,
  tradingHours: {},
};

function makeMsg(
  id: number,
  isoTime: string,
  patch: Partial<ChatMessageItem> = {},
): ChatMessageItem {
  return {
    id,
    accountId: "acct-a",
    authorName: "별빛트레이더",
    authorIsOperator: false,
    isMine: false,
    body: `메시지 ${id}`,
    hidden: false,
    createdAtMs: Date.parse(isoTime),
    voteCount: 0,
    voted: false,
    replyTo: null,
    ...patch,
  };
}

describe("chatModel", () => {
  it("groups adjacent messages from the same accountId within 3 minutes and splits beyond 3 minutes or for withdrawn users", () => {
    const nowSec = Math.floor(Date.parse("2026-11-09T10:30:00+09:00") / 1000);
    const items = buildChatTimeline(
      [
        makeMsg(1, "2026-11-09T10:00:00+09:00", { accountId: "acct-a" }),
        makeMsg(2, "2026-11-09T10:03:00+09:00", { accountId: "acct-a" }),
        makeMsg(3, "2026-11-09T10:06:01+09:00", { accountId: "acct-a" }),
        makeMsg(4, "2026-11-09T10:07:00+09:00", { accountId: null, authorName: "탈퇴한 회원" }),
        makeMsg(5, "2026-11-09T10:08:00+09:00", { accountId: null, authorName: "탈퇴한 회원" }),
      ],
      EMPTY_CALENDAR,
      nowSec,
    );

    expect(items.map((item) => (item.kind === "divider" ? `div:${item.label}` : `grp:${item.messages.map((m) => m.id).join(",")}`))).toEqual([
      "div:11월 9일 월요일",
      "grp:1,2",
      "grp:3",
      "grp:4",
      "grp:5",
    ]);
  });

  it("emits regular-market open and close dividers on trading days and breaks author groups across them", () => {
    const nowSec = Math.floor(Date.parse("2026-11-09T16:00:00+09:00") / 1000);
    const items = buildChatTimeline(
      [
        makeMsg(1, "2026-11-09T08:59:00+09:00", { accountId: "acct-a" }),
        makeMsg(2, "2026-11-09T09:01:00+09:00", { accountId: "acct-a" }),
        makeMsg(3, "2026-11-09T15:29:00+09:00", { accountId: "acct-b" }),
        makeMsg(4, "2026-11-09T15:30:00+09:00", { accountId: "acct-b" }),
      ],
      EMPTY_CALENDAR,
      nowSec,
    );

    expect(items.map((item) => (item.kind === "divider" ? `${item.variant}:${item.label}` : `grp:${item.messages.map((m) => m.id).join(",")}`))).toEqual([
      "date:11월 9일 월요일",
      "grp:1",
      "market_open:09:00 정규장 시작",
      "grp:2",
      "grp:3",
      "market_close:15:30 정규장 마감",
      "grp:4",
    ]);
  });

  it("respects custom trading hours for a date and omits regular-market dividers on weekends and holidays", () => {
    const nowSec = Math.floor(Date.parse("2026-11-12T17:00:00+09:00") / 1000);
    const calendar: ChatTimelineCalendar = {
      closedDays: ["20261110"],
      openOverrides: [],
      marketClosedToday: null,
      tradingHours: {
        "20261112": { openMinute: 10 * 60, closeMinute: 16 * 60 + 30 },
      },
    };
    const items = buildChatTimeline(
      [
        makeMsg(1, "2026-11-08T08:50:00+09:00"),
        makeMsg(2, "2026-11-08T09:10:00+09:00"),
        makeMsg(3, "2026-11-08T15:40:00+09:00"),
        makeMsg(4, "2026-11-10T08:50:00+09:00"),
        makeMsg(5, "2026-11-10T09:10:00+09:00"),
        makeMsg(6, "2026-11-12T09:50:00+09:00"),
        makeMsg(7, "2026-11-12T10:05:00+09:00"),
        makeMsg(8, "2026-11-12T16:35:00+09:00"),
      ],
      calendar,
      nowSec,
    );

    const dividers = items
      .filter((item) => item.kind === "divider")
      .map((item) => `${item.variant}:${item.label}`);
    expect(dividers).toEqual([
      "date:11월 8일 일요일",
      "date:11월 10일 화요일",
      "date:11월 12일 목요일",
      "market_open:10:00 정규장 시작",
      "market_close:16:30 정규장 마감",
    ]);
  });

  it("formats KST clock, blocked date, sanction labels, and strips $ mention prefixes", () => {
    const ts = Date.parse("2026-11-09T09:05:00+09:00");
    expect(formatChatClockKst(ts)).toBe("09:05");
    expect(formatBlockedDateKst(ts)).toBe("2026.11.09 차단");
    expect(sanctionDurationLabel("1d")).toBe("1일");
    expect(sanctionDurationLabel("7d")).toBe("7일");
    expect(sanctionDurationLabel("permanent")).toBe("영구");
    expect(stripDollarPrefix("$삼성전자 와 $000660 강세")).toBe("삼성전자 와 000660 강세");
  });
});
