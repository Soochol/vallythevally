import { useAlertCenterStore } from "../../stores/alertCenter";
import { NoticeBannerFrame } from "./NoticeBannerFrame";
import { useImportantNotice } from "./useImportantNotice";

export function ImportantNoticeBanner() {
  const { notice, dismissing, dismiss } = useImportantNotice();
  const showBroadcast = useAlertCenterStore((s) => s.showBroadcast);
  if (notice === null) return null;

  return (
    <NoticeBannerFrame
      notice={notice}
      dismissing={dismissing}
      onDismiss={dismiss}
      action={
        <button type="button" className="btn-ghost btn-sm" onClick={() => showBroadcast(notice.id)}>
          알림에서 보기
        </button>
      }
    />
  );
}
