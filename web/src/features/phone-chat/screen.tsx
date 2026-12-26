import { ChatTab } from "../community/ChatTab";

export default function PhoneChatScreen() {
  return (
    <div className="phone-shell-screen ch-phone" data-testid="phone-chat-screen">
      <ChatTab surface="phone" />
    </div>
  );
}
