import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type BroadcastItem, dismissBroadcast, fetchInbox } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { syncImportantBanner, useCommPanelStore } from "../../stores/commPanel";

export interface ImportantNotice {
  readonly notice: BroadcastItem | null;
  readonly dismissing: boolean;
  dismiss(): void;
}

export function useImportantNotice(): ImportantNotice {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const notice = useCommPanelStore((s) => s.importantBanner);
  const setImportantBanner = useCommPanelStore((s) => s.setImportantBanner);
  const queryClient = useQueryClient();
  const [dismissing, setDismissing] = useState(false);

  const inboxQuery = useQuery({
    queryKey: ["community", "inbox"],
    queryFn: ({ signal }) => fetchInbox(signal),
    enabled: publicMode && signedIn,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (inboxQuery.data) syncImportantBanner(inboxQuery.data);
  }, [inboxQuery.data]);

  const dismiss = async () => {
    if (dismissing || notice === null) return;
    setDismissing(true);
    setImportantBanner(null);
    try {
      await dismissBroadcast(notice.id);
      void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
    } catch {
      return;
    } finally {
      setDismissing(false);
    }
  };

  return { notice, dismissing, dismiss: () => void dismiss() };
}
