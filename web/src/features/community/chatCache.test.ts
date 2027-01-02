import { describe, expect, it } from "vitest";
import type { ChatListResponse, ChatMessageItem } from "../../api/community";
import {
  patchChatAuthorSanction,
  patchChatVote,
  removeChatMessages,
  removeMutedAuthorFromChat,
  upsertChatMessage,
} from "./chatCache";

function msg(id: number, patch: Partial<ChatMessageItem> = {}): ChatMessageItem {
  return {
    id,
    accountId: "acct-a",
    authorName: "앨리스",
    authorIsOperator: false,
    isMine: false,
    body: `메시지 ${id}`,
    hidden: false,
    voteCount: 0,
    voted: false,
    replyTo: null,
    mentions: [],
    callsMe: false,
    createdAtMs: 1_700_000_000_000 + id * 1000,
    ...patch,
  };
}

describe("chatCache", () => {
  it("메시지 추가·갱신, 삭제 시 답장 참조 unavailable 전환, 추천·제재·차단 반영을 순수하게 처리한다", () => {
    const initial: ChatListResponse = {
      onlineCount: 4,
      messages: [
        msg(1, { accountId: "acct-a", authorName: "앨리스" }),
        msg(2, {
          accountId: "acct-b",
          authorName: "밥",
          replyTo: { status: "available", id: 1, authorName: "앨리스", excerpt: "메시지 1" },
        }),
      ],
    };

    const upserted = upsertChatMessage(initial, msg(3, { accountId: "acct-c", authorName: "캐롤" }))!;
    expect(upserted.messages.map((m) => m.id)).toEqual([1, 2, 3]);

    const voted = patchChatVote(upserted, 2, 5, true)!;
    expect(voted.messages.find((m) => m.id === 2)).toMatchObject({ voteCount: 5, voted: true });

    const sanctioned = patchChatAuthorSanction(voted, "acct-b", {
      id: "snc_1",
      duration: "7d",
      expiresAtMs: 2_000_000_000_000,
    })!;
    expect(sanctioned.messages.find((m) => m.id === 2)?.authorSanction?.duration).toBe("7d");

    const afterDelete = removeChatMessages(sanctioned, [1])!;
    expect(afterDelete.messages.map((m) => m.id)).toEqual([2, 3]);
    expect(afterDelete.messages.find((m) => m.id === 2)?.replyTo).toEqual({
      status: "unavailable",
      id: null,
    });

    const afterMute = removeMutedAuthorFromChat(initial, "acct-a")!;
    expect(afterMute.messages.map((m) => m.id)).toEqual([2]);
    expect(afterMute.messages[0]?.replyTo).toEqual({ status: "unavailable", id: null });
  });

  it("한꺼번에 지운 메시지를 모두 빼고 그 메시지에 단 답장은 원문을 가린다", () => {
    const before: ChatListResponse = { onlineCount: 2, messages: [msg(1), msg(2), msg(3, { replyTo: { status: "available", id: 2, authorName: "앨리스", excerpt: "메시지 2" } })] };
    const after = removeChatMessages(before, [1, 2])!;
    expect(after.messages.map((m) => m.id)).toEqual([3]);
    expect(after.messages[0]?.replyTo).toEqual({ status: "unavailable", id: null });
  });

  it("이름을 바꾼 사람의 새 말이 오면 그 사람의 앞선 말과 답장 머리도 새 이름으로 바꾼다", () => {
    const before: ChatListResponse = {
      onlineCount: 2,
      messages: [
        msg(1, { accountId: "acct-a", authorName: "옛이름" }),
        msg(2, {
          accountId: "acct-b",
          authorName: "밥",
          replyTo: { status: "available", id: 1, authorName: "옛이름", excerpt: "메시지 1" },
        }),
      ],
    };
    const after = upsertChatMessage(before, msg(3, { accountId: "acct-a", authorName: "schu" }))!;
    expect(after.messages.map((item) => item.authorName)).toEqual(["schu", "밥", "schu"]);
    expect(after.messages[1]?.replyTo).toMatchObject({ authorName: "schu" });

    const late = upsertChatMessage(after, msg(1, { accountId: "acct-a", authorName: "옛이름" }))!;
    expect(late.messages.map((item) => item.authorName)).toEqual(["schu", "밥", "schu"]);
  });

  it("탈퇴한 사람끼리는 이름을 옮기지 않는다", () => {
    const before: ChatListResponse = { onlineCount: 1, messages: [msg(1, { accountId: null, authorName: "탈퇴한 사용자" })] };
    const after = upsertChatMessage(before, msg(2, { accountId: null, authorName: "다른 이름" }))!;
    expect(after.messages.map((item) => item.authorName)).toEqual(["탈퇴한 사용자", "다른 이름"]);
  });
});
