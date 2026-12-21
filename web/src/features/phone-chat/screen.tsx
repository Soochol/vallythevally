import { ChatTab } from "../community/ChatTab";
import type { PhoneScreenProps } from "../phone-shell/registry";

export default function PhoneChatScreen({
  onOpenMenu,
  menuButtonRef,
  menuOpen,
}: PhoneScreenProps) {
  return (
    <div className="phone-shell-screen ch-phone" data-testid="phone-chat-screen">
      <ChatTab
        surface="phone"
        onOpenMenu={onOpenMenu}
        menuButtonRef={menuButtonRef}
        menuOpen={menuOpen}
      />
    </div>
  );
}
