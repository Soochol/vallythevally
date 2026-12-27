import type { BroadcastItem, InboxNotificationItem, InboxResponse } from "../../api/community";
import type { EtfAlertRing } from "../../stores/etfAlerts";
import type { IndicatorRing } from "../../stores/indicatorAlerts";
import { isRung, isUnseen, type PriceAlert, type RungAlert } from "../../stores/priceAlerts";

interface Base {
  readonly key: string;
  readonly atMs: number;
  readonly unseen: boolean;
}

export type ReceivedAlert = Base &
  (
    | { readonly kind: "price"; readonly alert: RungAlert }
    | { readonly kind: "etf"; readonly ring: EtfAlertRing }
    | { readonly kind: "indicator"; readonly ring: IndicatorRing }
    | { readonly kind: "replies"; readonly postId: string; readonly items: readonly [InboxNotificationItem, ...InboxNotificationItem[]] }
    | { readonly kind: "notification"; readonly item: InboxNotificationItem }
    | { readonly kind: "broadcast"; readonly item: BroadcastItem }
  );

export interface AlertSources {
  readonly alerts: readonly PriceAlert[];
  readonly rings: readonly EtfAlertRing[];
  readonly indicatorRings?: readonly IndicatorRing[];
  readonly inbox: InboxResponse | undefined;
}

export const broadcastKey = (id: string): string => `broadcast:${id}`;

function inboxAlerts({ notifications, broadcasts }: InboxResponse): readonly ReceivedAlert[] {
  const threads = new Map<string, [InboxNotificationItem, ...InboxNotificationItem[]]>();
  const single: ReceivedAlert[] = [];
  for (const item of [...notifications].sort((a, b) => b.createdAtMs - a.createdAtMs)) {
    const unseen = item.readAtMs === null;
    if (item.kind !== "reply" || item.refId === null) {
      single.push({ kind: "notification", key: `notification:${item.id}`, atMs: item.createdAtMs, unseen, item });
      continue;
    }
    const thread = `replies:${item.refId}:${unseen ? "unseen" : "seen"}`;
    const known = threads.get(thread);
    if (known) known.push(item);
    else threads.set(thread, [item]);
  }
  const replies = [...threads].map(([key, items]): ReceivedAlert => ({ kind: "replies", key, atMs: items[0].createdAtMs, unseen: items[0].readAtMs === null, postId: items[0].refId!, items }));
  const sent = broadcasts
    .filter((item) => item.retractedAtMs == null)
    .map((item): ReceivedAlert => ({ kind: "broadcast", key: broadcastKey(item.id), atMs: item.createdAtMs, unseen: item.read !== true, item }));
  return [...replies, ...single, ...sent];
}

export function receivedAlerts({ alerts, rings, indicatorRings = [], inbox }: AlertSources): readonly ReceivedAlert[] {
  const price = alerts.filter(isRung).map((alert): ReceivedAlert => ({ kind: "price", key: `price:${alert.id}`, atMs: alert.ring.atMs, unseen: isUnseen(alert), alert }));
  const etf = rings.map((ring): ReceivedAlert => ({ kind: "etf", key: `etf:${ring.id}`, atMs: ring.rungAtMs, unseen: !ring.seen, ring }));
  const indicator = indicatorRings.map((ring): ReceivedAlert => ({ kind: "indicator", key: `indicator:${ring.id}`, atMs: ring.atMs, unseen: !ring.seen, ring }));
  return [...price, ...etf, ...indicator, ...(inbox ? inboxAlerts(inbox) : [])].sort((a, b) => b.atMs - a.atMs);
}

export const unseenCount = (items: readonly ReceivedAlert[]): number => items.filter((item) => item.unseen).length;
