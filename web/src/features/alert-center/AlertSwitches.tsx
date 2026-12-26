import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { setBrowserNotice, useBrowserNoticeStore } from "../price-alerts/browserNotice";
import { Switch } from "../ui/Switch";

const NOTICE_REFUSED = {
  blocked: "브라우저가 이 사이트의 알림을 막아 두었습니다. 주소창 왼쪽 사이트 설정에서 알림을 허용해 주세요",
  unsupported: "이 브라우저는 알림을 지원하지 않습니다",
} as const;

export function AlertSwitches() {
  const soundOn = useUiStore((s) => s.prefs.sounds.priceAlert);
  const setSounds = useUiStore((s) => s.setSounds);
  const noticeOn = useBrowserNoticeStore((s) => s.on);
  const openSettings = useSelectionStore((s) => s.openSystemSettings);
  const showToast = useSelectionStore((s) => s.showToast);
  const changeNotice = async (on: boolean) => {
    const answer = await setBrowserNotice(on);
    if (answer !== "changed") showToast(NOTICE_REFUSED[answer]);
  };
  return (
    <div className="al-switches">
      <Switch label="소리" checked={soundOn} onChange={(priceAlert) => setSounds((sounds) => ({ ...sounds, priceAlert }))} />
      <Switch label="다른 탭을 볼 때 브라우저 알림" checked={noticeOn} onChange={(on) => void changeNotice(on)} />
      <button type="button" className="btn-ghost btn-sm al-sound-link" onClick={() => openSettings({ at: "menu", menu: "sounds" })}>소리 바꾸기</button>
    </div>
  );
}
