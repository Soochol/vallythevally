import type { ChatMessageItem } from "../../api/community";
import { useServerTimePassed } from "../../api/serverClock";

const CHAT_DELETE_WINDOW_MS = 120_000;

export function useChatSelfDeleteOpen(message: ChatMessageItem): boolean {
  return !useServerTimePassed(message.createdAtMs + CHAT_DELETE_WINDOW_MS);
}
