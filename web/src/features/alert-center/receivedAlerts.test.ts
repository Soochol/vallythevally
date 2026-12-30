import { expect, test } from "vitest";
import type { BroadcastItem, InboxNotificationItem, InboxResponse } from "../../api/community";
import { parseEtfAlerts } from "../../stores/etfAlerts";
import type { PriceAlert } from "../../stores/priceAlerts";
import { receivedAlerts, unseenCount } from "./receivedAlerts";

const note = (id: string, createdAtMs: number, change: Partial<InboxNotificationItem> = {}): InboxNotificationItem => ({ id, kind: "reply", title: "내 글", body: `${id} 본문`, refId: "p1", readAtMs: null, createdAtMs, ...change });
const broadcast = (id: string, createdAtMs: number, change: Partial<BroadcastItem> = {}): BroadcastItem => ({ id, kind: "broadcast", severity: "normal", title: id, body: "본문", visibleUntilMs: createdAtMs + 1, createdAtMs, ...change });
const inbox = (notifications: readonly InboxNotificationItem[], broadcasts: readonly BroadcastItem[] = []): InboxResponse => ({ notifications, broadcasts, importantBanner: null, unreadCount: 0 });
const price = (id: string, ringAtMs: number | null): PriceAlert => ({ id, code: "005930", name: "삼성전자", price: 70_000, side: "up", armedAtMs: 1, leaving: false, ring: ringAtMs === null ? null : { atMs: ringAtMs, price: 70_000, seen: false } });
const ringsOf = (ring: Record<string, unknown>) => parseEtfAlerts(JSON.stringify({ rules: [], rungKeys: [], rings: [{ id: "e1", day: "2026-12-23", code: "000660", name: "SK하이닉스", kind: "added", fundCount: 1, fundName: "KODEX 가", ...ring }] })).rings;

test("여섯 갈래를 최신순 한 목록으로 섞고 기다리는 가격과 거둔 방송은 뺀다", () => {
  const items = receivedAlerts({
    alerts: [price("rung", 500), price("waiting", null)],
    rings: ringsOf({ rungAtMs: 300, seen: false }),
    inbox: inbox(
      [note("reply", 600), note("pick", 200, { kind: "editor_pick" })],
      [broadcast("live", 400), broadcast("gone", 900, { retractedAtMs: 901 })],
    ),
  });
  expect(items.map((item) => [item.kind, item.atMs])).toEqual([["replies", 600], ["price", 500], ["broadcast", 400], ["etf", 300], ["notification", 200]]);
  expect(unseenCount(items)).toBe(5);
});

test("같은 글의 안 본 댓글은 한 줄로 묶고 읽은 댓글은 다른 줄로 남긴다", () => {
  const items = receivedAlerts({
    alerts: [],
    rings: [],
    inbox: inbox([note("a", 100), note("b", 300), note("c", 200), note("old", 50, { readAtMs: 60 }), note("other", 40, { refId: "p2" })]),
  });
  expect(items.map((item) => (item.kind === "replies" ? [item.postId, item.unseen, item.atMs, item.items.map(({ id }) => id)] : item.kind))).toEqual([
    ["p1", true, 300, ["b", "c", "a"]],
    ["p1", false, 50, ["old"]],
    ["p2", true, 40, ["other"]],
  ]);
  expect(unseenCount(items)).toBe(2);
});

test("글이 없는 댓글 알림은 묶지 않고 읽은 공지는 안 본 수에 넣지 않는다", () => {
  const items = receivedAlerts({ alerts: [], rings: [], inbox: inbox([note("a", 100, { refId: null })], [broadcast("seen", 50, { read: true })]) });
  expect(items.map((item) => [item.kind, item.unseen])).toEqual([["notification", true], ["broadcast", false]]);
});

test("울린 시각이 없는 옛 ETF 알림은 그날 KST 0시로 놓인다", () => {
  const [item] = receivedAlerts({ alerts: [], rings: ringsOf({ seen: true }), inbox: undefined });
  expect(item).toMatchObject({ kind: "etf", atMs: Date.parse("2026-12-22T15:00:00Z"), unseen: false });
});
