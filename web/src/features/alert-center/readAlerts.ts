import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { type InboxResponse, markInboxRead } from "../../api/community";
import { markEtfRingsSeen } from "../../stores/etfAlerts";
import { markIndicatorRingsSeen } from "../../stores/indicatorAlerts";
import { markAlertsSeen } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import type { ReceivedAlert } from "./receivedAlerts";
import { INBOX_QUERY_KEY, useInboxEnabled } from "./useReceivedAlerts";

export const READ_FAILED_TEXT = "읽음으로 바꾸지 못했습니다";

type InboxRead = Parameters<typeof markInboxRead>[0];

export function inboxReadOf(alert: ReceivedAlert): InboxRead | null {
  if (!alert.unseen) return null;
  if (alert.kind === "replies") return { ids: alert.items.map((item) => item.id) };
  if (alert.kind === "notification") return { ids: [alert.item.id] };
  if (alert.kind === "broadcast") return { broadcastIds: [alert.item.id] };
  return null;
}

export function applyInboxRead(inbox: InboxResponse, { ids, broadcastIds, all }: InboxRead, nowMs: number): InboxResponse {
  const notifications = inbox.notifications.map((item) => (item.readAtMs === null && (all || ids?.includes(item.id)) ? { ...item, readAtMs: nowMs } : item));
  const broadcasts = inbox.broadcasts.map((item) => (all || broadcastIds?.includes(item.id) ? { ...item, read: true } : item));
  const unreadCount = notifications.filter((item) => item.readAtMs === null).length + broadcasts.filter((item) => item.retractedAtMs == null && item.read !== true).length;
  return { ...inbox, notifications, broadcasts, unreadCount };
}

export function useReadAlerts() {
  const queryClient = useQueryClient();
  const enabled = useInboxEnabled();

  const readInbox = useCallback(async (request: InboxRead) => {
    await queryClient.cancelQueries({ queryKey: INBOX_QUERY_KEY });
    queryClient.setQueryData<InboxResponse>(INBOX_QUERY_KEY, (inbox) => (inbox ? applyInboxRead(inbox, request, Date.now()) : inbox));
    try {
      await markInboxRead(request);
    } catch {
      useSelectionStore.getState().showToast(READ_FAILED_TEXT, { tone: "error" });
    }
    await queryClient.invalidateQueries({ queryKey: INBOX_QUERY_KEY });
  }, [queryClient]);

  return useMemo(() => ({
    readOne(alert: ReceivedAlert): void {
      if (alert.kind === "price") {
        markAlertsSeen(new Set([alert.alert.id]));
        return;
      }
      if (alert.kind === "etf") {
        markEtfRingsSeen(new Set([alert.ring.id]));
        return;
      }
      if (alert.kind === "indicator") {
        markIndicatorRingsSeen(new Set([alert.ring.id]));
        return;
      }
      const request = inboxReadOf(alert);
      if (request) void readInbox(request);
    },
    readAll(): void {
      markAlertsSeen();
      markEtfRingsSeen();
      markIndicatorRingsSeen();
      if (enabled) void readInbox({ all: true });
    },
  }), [enabled, readInbox]);
}
