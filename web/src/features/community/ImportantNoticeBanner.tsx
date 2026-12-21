import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { dismissBroadcast, fetchInbox } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { CloseIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import "./community.css";

export function ImportantNoticeBanner() {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const banner = useCommPanelStore((s) => s.importantBanner);
  const openNewsItem = useCommPanelStore((s) => s.openNewsItem);
  const setImportantBanner = useCommPanelStore((s) => s.setImportantBanner);
  const setUnreadNews = useCommPanelStore((s) => s.setUnreadNews);
  const queryClient = useQueryClient();
  const [dismissing, setDismissing] = useState(false);

  const inboxQuery = useQuery({
    queryKey: ["community", "inbox"],
    queryFn: ({ signal }) => fetchInbox(signal),
    enabled: publicMode && signedIn,
    staleTime: 30_000,
  });

  useEffect(() => {
    const data = inboxQuery.data;
    if (!data) return;
    const store = useCommPanelStore.getState();
    if (!(store.open && store.tab === "news")) {
      setUnreadNews(data.unreadCount);
    }
    setImportantBanner(
      data.importantBanner && data.importantBanner.retractedAtMs == null ? data.importantBanner : null,
    );
  }, [inboxQuery.data, setImportantBanner, setUnreadNews]);

  if (banner === null) return null;

  const handleDismiss = async () => {
    if (dismissing) return;
    setDismissing(true);
    setImportantBanner(null);
    try {
      await dismissBroadcast(banner.id);
      void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
    } catch {
      return;
    } finally {
      setDismissing(false);
    }
  };

  return (
    <div className="comm-notice-banner" role="region" aria-label="중요 공지" data-testid="important-notice-banner">
      <Badge tone="warning" size="sm">중요 공지</Badge>
      <div className="comm-notice-banner-text">
        <strong className="comm-notice-banner-title">{banner.title}</strong>
        {banner.body && <span className="comm-notice-banner-body">{banner.body}</span>}
      </div>
      <div className="comm-notice-banner-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={() => openNewsItem(banner.id)}>
          소식에서 보기
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="중요 공지 닫기"
          disabled={dismissing}
          onClick={() => void handleDismiss()}
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
