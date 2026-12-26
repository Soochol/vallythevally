import type { QueryClient } from "@tanstack/react-query";
import { type ChatListResponse, type ChatMessageItem, fetchChatMessages } from "../../api/community";

export const CHAT_KEY = ["community", "chat"] as const;

const LATEST_PAGE = 50;
const OLDER_PAGE = 200;

export function oldestMessageId(messages: readonly ChatMessageItem[] = []): number | null {
  return messages.reduce<number | null>((oldest, { id }) => (oldest === null || id < oldest ? id : oldest), null);
}

function prependOlder(
  older: readonly ChatMessageItem[],
  messages: readonly ChatMessageItem[],
): readonly ChatMessageItem[] {
  const held = new Set(messages.map((message) => message.id));
  return [...older.filter((message) => !held.has(message.id)), ...messages];
}

export async function readChat(queryClient: QueryClient, signal?: AbortSignal): Promise<ChatListResponse> {
  const latest = await fetchChatMessages({ limit: LATEST_PAGE }, signal);
  let messages = latest.messages;
  for (;;) {
    const wanted = oldestMessageId(queryClient.getQueryData<ChatListResponse>(CHAT_KEY)?.messages);
    const reached = oldestMessageId(messages);
    if (wanted === null || reached === null || reached <= wanted) break;
    const older = await fetchChatMessages({ limit: OLDER_PAGE, before: reached }, signal);
    if (older.messages.length === 0) break;
    messages = prependOlder(older.messages, messages);
  }
  return { ...latest, messages };
}

export async function loadChatBackTo(queryClient: QueryClient, id: number): Promise<"present" | "gone"> {
  for (;;) {
    const held = queryClient.getQueryData<ChatListResponse>(CHAT_KEY)?.messages;
    if (held?.some((message) => message.id === id)) return "present";
    const oldest = oldestMessageId(held);
    if (oldest === null || oldest <= id) return "gone";
    const older = await fetchChatMessages({ limit: OLDER_PAGE, before: oldest });
    if (older.messages.length === 0) return "gone";
    queryClient.setQueryData<ChatListResponse>(CHAT_KEY, (prev) =>
      prev && { ...prev, messages: prependOlder(older.messages, prev.messages) },
    );
  }
}
