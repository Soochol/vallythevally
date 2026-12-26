import { describe, expect, it } from "vitest";
import type { ChatMessageItem } from "../../api/community";
import {
  buildChatTimeline,
  type ChatTimelineCalendar,
  formatBlockedDateKst,
  formatChatClockKst,
  recentSpeakers,
  sanctionDurationLabel,
  splitBodyByMentions,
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
    mentions: [],
    callsMe: false,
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

describe("recentSpeakers", () => {
  it("최근에 말한 순서로 한 사람씩 모으고 나와 탈퇴한 계정은 뺀다", () => {
    const at = "2026-11-09T10:00:00+09:00";
    const speakers = recentSpeakers(
      [
        makeMsg(1, at, { accountId: "a", authorName: "가" }),
        makeMsg(2, at, { accountId: "b", authorName: "나", authorLevel: 7 }),
        makeMsg(3, at, { accountId: null, authorName: "탈퇴한 사용자" }),
        makeMsg(4, at, { accountId: "me", authorName: "본인" }),
        makeMsg(5, at, { accountId: "mine", authorName: "본인2", isMine: true }),
        makeMsg(6, at, { accountId: "op", authorName: "지기", authorIsOperator: true, authorLevel: 9 }),
        makeMsg(7, at, { accountId: "a", authorName: "가" }),
      ],
      "me",
    );
    expect(speakers).toEqual([
      { accountId: "a", name: "가", isOperator: false, level: null },
      { accountId: "op", name: "지기", isOperator: true, level: null },
      { accountId: "b", name: "나", isOperator: false, level: 7 },
    ]);
  });
});

describe("splitBodyByMentions", () => {
  it("코드 포인트 자리로 부르기를 나눈다", () => {
    expect(splitBodyByMentions("🚀 @schu 봐", [{ start: 2, length: 5, accountId: "a" }])).toEqual([
      { kind: "text", text: "🚀 " },
      { kind: "call", text: "@schu", accountId: "a" },
      { kind: "text", text: " 봐" },
    ]);
  });

  it("계정이 없는 자리와 본문을 벗어난 자리는 보통 글자로 둔다", () => {
    expect(splitBodyByMentions("탈퇴한 사용자 안녕", [{ start: 0, length: 7, accountId: null }])).toEqual([{ kind: "text", text: "탈퇴한 사용자 안녕" }]);
    expect(splitBodyByMentions("짧다", [{ start: 1, length: 9, accountId: "a" }])).toEqual([{ kind: "text", text: "짧다" }]);
  });
});
