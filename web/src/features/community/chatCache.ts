import type {
  ChatAuthorSanctionItem,
  ChatListResponse,
  ChatMessageItem,
  ChatReplyItem,
} from "../../api/community";

const UNAVAILABLE_REPLY: ChatReplyItem = { status: "unavailable", id: null };

export function upsertChatMessage(
  prev: ChatListResponse | undefined,
  message: ChatMessageItem,
): ChatListResponse | undefined {
  if (!prev) return prev;
  const idx = prev.messages.findIndex((item) => item.id === message.id);
  if (idx >= 0) {
    const next = [...prev.messages];
    next[idx] = message;
    return { ...prev, messages: next };
  }
  return { ...prev, messages: [...prev.messages, message] };
}

export function removeChatMessage(
  prev: ChatListResponse | undefined,
  id: number,
): ChatListResponse | undefined {
  if (!prev) return prev;
  let changed = false;
  const messages: ChatMessageItem[] = [];
  for (const item of prev.messages) {
    if (item.id === id) {
      changed = true;
      continue;
    }
    if (item.replyTo !== null && item.replyTo.status === "available" && item.replyTo.id === id) {
      changed = true;
      messages.push({ ...item, replyTo: UNAVAILABLE_REPLY });
    } else {
      messages.push(item);
    }
  }
  return changed ? { ...prev, messages } : prev;
}

export function patchChatVote(
  prev: ChatListResponse | undefined,
  id: number,
  voteCount: number,
  voted?: boolean,
): ChatListResponse | undefined {
  if (!prev) return prev;
  let changed = false;
  const messages = prev.messages.map((item) => {
    if (item.id !== id) return item;
    const nextVoted = voted !== undefined ? voted : item.voted;
    if (item.voteCount === voteCount && item.voted === nextVoted) return item;
    changed = true;
    return { ...item, voteCount, voted: nextVoted };
  });
  return changed ? { ...prev, messages } : prev;
}

export function patchChatAuthorSanction(
  prev: ChatListResponse | undefined,
  accountId: string,
  sanction: ChatAuthorSanctionItem | null,
): ChatListResponse | undefined {
  if (!prev) return prev;
  let changed = false;
  const messages = prev.messages.map((item) => {
    if (item.accountId !== accountId) return item;
    changed = true;
    return { ...item, authorSanction: sanction };
  });
  return changed ? { ...prev, messages } : prev;
}

export function removeMutedAuthorFromChat(
  prev: ChatListResponse | undefined,
  accountId: string,
): ChatListResponse | undefined {
  if (!prev) return prev;
  const mutedMsgIds = new Set<number>();
  for (const item of prev.messages) {
    if (item.accountId === accountId) mutedMsgIds.add(item.id);
  }
  if (mutedMsgIds.size === 0) return prev;
  const messages: ChatMessageItem[] = [];
  for (const item of prev.messages) {
    if (item.accountId === accountId) continue;
    if (
      item.replyTo !== null &&
      item.replyTo.status === "available" &&
      mutedMsgIds.has(item.replyTo.id)
    ) {
      messages.push({ ...item, replyTo: UNAVAILABLE_REPLY });
    } else {
      messages.push(item);
    }
  }
  return { ...prev, messages };
}
