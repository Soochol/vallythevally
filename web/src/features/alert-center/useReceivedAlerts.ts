import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useEtfAlertsStore } from "../../stores/etfAlerts";
import { useIndicatorAlertsStore } from "../../stores/indicatorAlerts";
import { usePriceAlertsStore } from "../../stores/priceAlerts";
import { receivedAlerts } from "./receivedAlerts";

export const INBOX_QUERY_KEY = ["community", "inbox"] as const;

export function useInboxEnabled(): boolean {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  return publicMode && signedIn;
}

export function useReceivedAlerts() {
  const enabled = useInboxEnabled();
  const inbox = useQuery({
    queryKey: INBOX_QUERY_KEY,
    queryFn: async ({ signal }) => (await import("../../api/community")).fetchInbox(signal),
    enabled,
    staleTime: 15_000,
  });
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const rings = useEtfAlertsStore((s) => s.rings);
  const indicatorRings = useIndicatorAlertsStore((s) => s.rings);
  const data = enabled ? inbox.data : undefined;
  const items = useMemo(() => receivedAlerts({ alerts, rings, indicatorRings, inbox: data }), [alerts, rings, indicatorRings, data]);
  return {
    items,
    inboxPending: enabled && inbox.isPending,
    inboxFailed: enabled && inbox.isLoadingError,
    retryInbox: () => void inbox.refetch(),
  };
}
