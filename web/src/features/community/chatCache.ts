import type {
  ChatAuthorSanctionItem,
  ChatListResponse,
  ChatMessageItem,
  ChatReplyItem,
} from "../../api/community";

const UNAVAILABLE_REPLY: ChatReplyItem = { status: "unavailable", id: null };

function withLatestName(messages: readonly ChatMessageItem[], accountId: string | null): readonly ChatMessageItem[] {
  if (accountId === null) return messages;
  const spoken = messages.filter((item) => item.accountId === accountId);
  const name = spoken.reduce((newest, item) => (item.id > newest.id ? item : newest)).authorName;
  if (spoken.every((item) => item.authorName === name)) return messages;
  const spokenIds = new Set(spoken.map((item) => item.id));
  return messages.map((item) => {
    const authorName = spokenIds.has(item.id) ? name : item.authorName;
    const replyTo =
      item.replyTo?.status === "available" && spokenIds.has(item.replyTo.id)
        ? { ...item.replyTo, authorName: name }
        : item.replyTo;
    return { ...item, authorName, replyTo };
  });
}

export function upsertChatMessage(
  prev: ChatListResponse | undefined,
  message: ChatMessageItem,
): ChatListResponse | undefined {
  if (!prev) return prev;
  const held = prev.messages.some((item) => item.id === message.id);
  const messages = held
    ? prev.messages.map((item) => (item.id === message.id ? message : item))
    : [...prev.messages, message];
  return { ...prev, messages: withLatestName(messages, message.accountId) };
}

export function removeChatMessages(
  prev: ChatListResponse | undefined,
  ids: readonly number[],
): ChatListResponse | undefined {
  if (!prev) return prev;
  const gone = new Set(ids);
  let changed = false;
  const messages: ChatMessageItem[] = [];
  for (const item of prev.messages) {
    if (gone.has(item.id)) {
      changed = true;
      continue;
    }
    if (item.replyTo !== null && item.replyTo.status === "available" && gone.has(item.replyTo.id)) {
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
