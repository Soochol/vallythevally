import { useSelectionStore } from "../../stores/selection";
import { setBrowserNotice, useBrowserNoticeStore } from "../price-alerts/browserNotice";
import { Switch } from "../ui/Switch";

const NOTICE_REFUSED = {
  blocked: "브라우저가 이 사이트의 알림을 막아 두었습니다. 주소창 왼쪽 사이트 설정에서 알림을 허용해 주세요",
  unsupported: "이 브라우저는 알림을 지원하지 않습니다",
} as const;

export function BrowserNoticeSwitch() {
  const noticeOn = useBrowserNoticeStore((s) => s.on);
  const showToast = useSelectionStore((s) => s.showToast);
  const changeNotice = async (on: boolean) => {
    const answer = await setBrowserNotice(on);
    if (answer !== "changed") showToast(NOTICE_REFUSED[answer]);
  };
  return <Switch label="다른 탭을 볼 때 브라우저 알림" checked={noticeOn} onChange={(on) => void changeNotice(on)} />;
}
