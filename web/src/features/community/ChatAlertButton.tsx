import { useRef, useState } from "react";
import { useCommPanelStore } from "../../stores/commPanel";
import { useMySoundsStore } from "../../stores/mySounds";
import { useUiStore } from "../../stores/ui";
import { BellIcon, BellOffIcon } from "../../ui/icons";
import { DropChoice, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { CHAT_SOUND_OPTIONS, choiceName } from "../sound-settings/soundCatalog";
import { openSystemSettings } from "../system-settings/open";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";

export function ChatAlertButton({ surface }: { readonly surface: "desktop" | "phone" }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const badgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const setBadgeMuted = useCommPanelStore((s) => s.setChatBadgeMuted);
  const sounds = useUiStore((s) => s.prefs.sounds);
  const setSounds = useUiStore((s) => s.setSounds);
  const mine = useMySoundsStore((s) => s.sounds);
  const hasBadge = surface === "desktop";
  const allOff = sounds.chat === "off" && (!hasBadge || badgeMuted);
  const Choice = surface === "phone" ? Segmented : DropChoice;
  const Bell = allOff ? BellOffIcon : BellIcon;

  return (
    <>
      <button
        ref={opener}
        type="button"
        className="ch-ico ch-ico-quiet"
        data-kept={allOff || open ? "" : undefined}
        aria-label="채팅 알림"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="채팅 알림"
        onClick={() => setOpen((shown) => !shown)}
      >
        <Bell size={surface === "phone" ? 20 : 16} />
      </button>
      {open && (
        <SettingsDrop anchor={opener} label="채팅 알림" testId="chat-alerts" size="small" nearOpener onClose={() => setOpen(false)}>
          {hasBadge && (
            <DropRow label="새 채팅 수">
              <div className="ch-alerts-line">
                <Switch size="sm" ariaLabel="새 채팅 수 표시" checked={!badgeMuted} onChange={(shown) => setBadgeMuted(!shown)} />
              </div>
            </DropRow>
          )}
          <DropRow label="소리">
            <Choice label="채팅 소리 낼 때" options={CHAT_SOUND_OPTIONS} value={sounds.chat} onChange={(chat) => setSounds((current) => ({ ...current, chat }))} />
          </DropRow>
          {surface === "desktop" && (
            <DropRow label="소리 종류">
              <div className="ch-alerts-line">
                <button
                  type="button"
                  className="ch-alerts-kind"
                  aria-label={`채팅 소리 종류 바꾸기, 지금 ${choiceName("chat", sounds, mine)}`}
                  onClick={() => {
                    setOpen(false);
                    openSystemSettings("sounds");
                  }}
                >
                  {choiceName("chat", sounds, mine)} · 바꾸기
                </button>
              </div>
            </DropRow>
          )}
        </SettingsDrop>
      )}
    </>
  );
}
