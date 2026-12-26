import {
  type HTMLAttributes,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ChatListResponse,
  type ChatMessageItem,
  createOpsSanction,
  deleteChatMessage,
  deleteOpsSanction,
  fetchMutedAccounts,
  muteAccount,
  reportContent,
  type SanctionDuration,
  toggleChatVote,
  unmuteAccount,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore, useServerModeStore } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import {
  BanIcon,
  BellIcon,
  BellOffIcon,
  ChevronLeftIcon,
  CloseIcon,
  MenuIcon,
} from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { ChatBlockList } from "./ChatBlockList";
import { useUnseenCallIds } from "./chatCalls";
import {
  patchChatAuthorSanction,
  patchChatVote,
  removeChatMessage,
  removeMutedAuthorFromChat,
  upsertChatMessage,
} from "./chatCache";
import { ChatComposer, type ChatComposerHandle } from "./ChatComposer";
import { CHAT_KEY, readChat } from "./chatHistory";
import { ChatMessageGroup } from "./ChatMessageGroup";
import { buildChatTimeline, recentSpeakers, sanctionAppliedMessage } from "./chatModel";
import { ChatOverlays, type ChatOverlayState } from "./ChatOverlays";
import { liveClient } from "./liveClient";
import { useCallJump } from "./useCallJump";
import { useCallsOutOfView } from "./useCallsOutOfView";
import { useChatSymbolQuotes } from "./useChatSymbolQuotes";
import "./chat.css";
import "./community.css";

const TOAST_DURATION_MS = 5000;

interface ChatToastState {
  readonly id: number;
  readonly text: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface ChatTabProps {
  readonly surface?: "desktop" | "phone";
  readonly onClose?: () => void;
  readonly onOpenMenu?: () => void;
  readonly menuButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly menuOpen?: boolean;
  readonly headerDragProps?: HTMLAttributes<HTMLElement>;
}

export function ChatTab({
  surface = "desktop",
  onClose,
  onOpenMenu,
  menuButtonRef,
  menuOpen = false,
  headerDragProps,
}: ChatTabProps) {
  const queryClient = useQueryClient();
  const account = useAccountStore((s) => s.status);
  const signedIn = account?.state === "signed_in";
  const currentAccountId = account?.state === "signed_in" ? account.accountId : null;
  const isOperator = useIsOperator();

  const clearUnreadChat = useCommPanelStore((s) => s.clearUnreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const setChatBadgeMuted = useCommPanelStore((s) => s.setChatBadgeMuted);
  const mutedAccountIds = useCommPanelStore((s) => s.mutedAccountIds);
  const setMutedAccountIds = useCommPanelStore((s) => s.setMutedAccountIds);
  const addMutedAccount = useCommPanelStore((s) => s.addMutedAccount);
  const removeMutedAccount = useCommPanelStore((s) => s.removeMutedAccount);
  const liveOnlineCount = useCommPanelStore((s) => s.onlineCount);

  const closedDays = useServerCalendarStore((s) => s.closedDays);
  const openOverrides = useServerCalendarStore((s) => s.openOverrides);
  const tradingHours = useServerCalendarStore((s) => s.tradingHours);
  const marketClosedToday = useServerModeStore((s) => s.marketClosedToday);
  const nowSec = useMarketSessionSeconds(true, false);

  const [panel, setPanel] = useState<"list" | "blocks">("list");
  const [replyTarget, setReplyTarget] = useState<ChatMessageItem | null>(null);
  const [activeToolsMsgId, setActiveToolsMsgId] = useState<number | null>(null);
  const [overlay, setOverlay] = useState<ChatOverlayState>({ kind: "none" });
  const [toast, setToast] = useState<ChatToastState | null>(null);

  const toastSeq = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [listElement, setListElement] = useState<HTMLDivElement | null>(null);
  const attachList = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    setListElement(node);
  }, []);
  const composerRef = useRef<ChatComposerHandle>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);

  const showChatToast = useCallback(
    (text: string, actionLabel?: string, onAction?: () => void) => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
      toastSeq.current += 1;
      const nextId = toastSeq.current;
      setToast({ id: nextId, text, actionLabel, onAction });
      toastTimer.current = setTimeout(() => {
        setToast((current) => (current?.id === nextId ? null : current));
      }, TOAST_DURATION_MS);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    clearUnreadChat();
  }, [clearUnreadChat]);

  const chatQuery = useQuery({
    queryKey: CHAT_KEY,
    queryFn: ({ signal }) => readChat(queryClient, signal),
    staleTime: 10_000,
  });

  const mutesQuery = useQuery({
    queryKey: ["community", "mutes"],
    queryFn: ({ signal }) => fetchMutedAccounts(signal),
    enabled: signedIn && !isOperator,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!mutesQuery.data) return;
    setMutedAccountIds(mutesQuery.data.mutes.map((item) => item.accountId));
  }, [mutesQuery.data, setMutedAccountIds]);

  useEffect(() => {
    return liveClient.subscribe((event) => {
      if (event.type === "chat") {
        clearUnreadChat();
      } else if (event.type === "chat_deleted") {
        setReplyTarget((current) => (current?.id === event.id ? null : current));
      }
    });
  }, [clearUnreadChat]);

  const messages = useMemo(() => {
    const rawList = chatQuery.data?.messages ?? [];
    const visible = rawList.filter(
      (msg) =>
        !msg.hidden &&
        (msg.accountId === null || !mutedAccountIds.has(msg.accountId)),
    );
    return [...visible].sort((a, b) => a.createdAtMs - b.createdAtMs || a.id - b.id);
  }, [chatQuery.data?.messages, mutedAccountIds]);

  const calendar = useMemo(
    () => ({
      closedDays,
      openOverrides,
      marketClosedToday,
      tradingHours,
    }),
    [closedDays, marketClosedToday, openOverrides, tradingHours],
  );

  const timeline = useMemo(
    () => buildChatTimeline(messages, calendar, nowSec, currentAccountId),
    [calendar, currentAccountId, messages, nowSec],
  );

  const symbolQuotes = useChatSymbolQuotes(messages);
  const speakers = useMemo(() => recentSpeakers(messages, currentAccountId), [currentAccountId, messages]);
  const unseenIds = useUnseenCallIds();
  const callsAway = useCallsOutOfView(listElement, unseenIds, messages);

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  useEffect(() => {
    if (panel !== "list") return;
    const el = listRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, panel, symbolQuotes.size]);

  const showJumpFailure = useCallback(
    (error: unknown) => {
      showChatToast(error instanceof ApiRequestError ? error.message : "이전 채팅을 불러오지 못했습니다");
    },
    [showChatToast],
  );
  const jumpToCall = useCallJump(listElement, messages, stickToBottomRef, showJumpFailure);

  const openMentioned = (accountId: string, name: string, anchor: HTMLElement) => {
    const latest = messages.findLast((message) => message.accountId === accountId) ?? null;
    setActiveToolsMsgId(null);
    setOverlay({
      kind: "profile",
      target: {
        accountId,
        authorName: name,
        authorIsOperator: latest?.authorIsOperator ?? false,
        level: latest?.authorLevel ?? null,
      },
      reportMessage: latest,
      anchor,
    });
  };

  const handleSent = (message: ChatMessageItem) => {
    setReplyTarget(null);
    stickToBottomRef.current = true;
    queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
      upsertChatMessage(prev, message),
    );
    if (queryClient.isFetching({ queryKey: CHAT_KEY, exact: true }) > 0) void queryClient.invalidateQueries({ queryKey: CHAT_KEY, exact: true });
  };

  const handleVote = async (msg: ChatMessageItem, isOwn: boolean) => {
    if (!signedIn || isOwn) return;
    setActiveToolsMsgId(null);
    try {
      const res = await toggleChatVote(msg.id);
      queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
        patchChatVote(prev, msg.id, res.voteCount, res.voted),
      );
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "추천을 처리하지 못했습니다");
    }
  };

  const handleDeleteMessage = async (msg: ChatMessageItem) => {
    try {
      await deleteChatMessage(msg.id);
      setOverlay({ kind: "none" });
      setActiveToolsMsgId(null);
      setReplyTarget((current) => (current?.id === msg.id ? null : current));
      queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
        removeChatMessage(prev, msg.id),
      );
      showChatToast("메시지를 삭제했습니다");
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "메시지를 삭제하지 못했습니다");
    }
  };

  const handleUnblock = async (accountId: string, authorName: string, quiet = false) => {
    try {
      await unmuteAccount(accountId);
      removeMutedAccount(accountId);
      void queryClient.invalidateQueries({ queryKey: ["community"] });
      if (!quiet) {
        showChatToast(`${authorName} 님의 차단을 풀었습니다`);
      }
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "차단 해제에 실패했습니다");
    }
  };

  const handleBlock = async (accountId: string, authorName: string) => {
    try {
      await muteAccount(accountId);
      setOverlay({ kind: "none" });
      setActiveToolsMsgId(null);
      addMutedAccount(accountId);
      setReplyTarget((current) => (current?.accountId === accountId ? null : current));
      queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
        removeMutedAuthorFromChat(prev, accountId),
      );
      void queryClient.invalidateQueries({ queryKey: ["community"] });
      showChatToast(`${authorName} 님을 차단했습니다`, "되돌리기", () => {
        void handleUnblock(accountId, authorName, true);
      });
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "차단에 실패했습니다");
    }
  };

  const handleReport = async (msg: ChatMessageItem) => {
    try {
      await reportContent({
        targetKind: "chat",
        targetId: String(msg.id),
        reason: "부적절한 채팅",
      });
      setOverlay({ kind: "none" });
      setActiveToolsMsgId(null);
      showChatToast("신고를 접수했습니다");
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다");
    }
  };

  const handleLiftSanction = async (
    sanctionId: string,
    accountId: string,
    authorName: string,
  ) => {
    try {
      await deleteOpsSanction(sanctionId);
      setOverlay({ kind: "none" });
      setActiveToolsMsgId(null);
      queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
        patchChatAuthorSanction(prev, accountId, null),
      );
      void queryClient.invalidateQueries({ queryKey: ["community", "profile", accountId] });
      showChatToast(`${authorName} 님의 활동 제한을 풀었습니다`);
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "활동 제한 해제에 실패했습니다");
    }
  };

  const handleSanction = async (params: {
    readonly message: ChatMessageItem | null;
    readonly accountId: string;
    readonly authorName: string;
    readonly duration: SanctionDuration;
    readonly reason: string;
    readonly deleteMessage: boolean;
  }) => {
    let sanctionRes;
    try {
      sanctionRes = await createOpsSanction({
        accountId: params.accountId,
        duration: params.duration,
        reason: params.reason,
      });
    } catch (err) {
      showChatToast(err instanceof ApiRequestError ? err.message : "활동 제한에 실패했습니다");
      return;
    }

    setOverlay({ kind: "none" });
    setActiveToolsMsgId(null);
    queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
      patchChatAuthorSanction(prev, params.accountId, {
        id: sanctionRes.sanction.id,
        duration: sanctionRes.sanction.duration,
        expiresAtMs: sanctionRes.sanction.expiresAtMs,
      }),
    );
    void queryClient.invalidateQueries({ queryKey: ["community", "profile", params.accountId] });

    let deleteFailed = false;
    if (params.deleteMessage && params.message !== null) {
      const targetMsg = params.message;
      try {
        await deleteChatMessage(targetMsg.id);
        setReplyTarget((current) => (current?.id === targetMsg.id ? null : current));
        queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
          removeChatMessage(prev, targetMsg.id),
        );
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === "not_found") {
          setReplyTarget((current) => (current?.id === targetMsg.id ? null : current));
          queryClient.setQueryData<ChatListResponse>(["community", "chat"], (prev) =>
            removeChatMessage(prev, targetMsg.id),
          );
        } else {
          deleteFailed = true;
        }
      }
    }

    const toastMessage = deleteFailed
      ? `${params.authorName} 님의 활동을 제한했으나 메시지는 삭제하지 못했습니다`
      : sanctionAppliedMessage(params.authorName, params.duration);
    showChatToast(toastMessage, "제한 풀기", () => {
      void handleLiftSanction(sanctionRes.sanction.id, params.accountId, params.authorName);
    });
  };

  const startReply = (msg: ChatMessageItem) => {
    setReplyTarget(msg);
    setActiveToolsMsgId(null);
    inputRef.current?.focus();
  };

  const onlineCount = liveOnlineCount ?? chatQuery.data?.onlineCount ?? 0;
  const inBlocks = panel === "blocks";
  const headerIconSize = surface === "phone" ? 20 : 16;
  const overlayMsgId =
    overlay.kind === "menu" || overlay.kind === "confirm_delete" || overlay.kind === "sanction"
      ? overlay.message.id
      : null;

  return (
    <div className="ch-root">
      <header
        className="ch-header"
        data-testid={surface === "desktop" ? "chat-window-head" : "phone-chat-head"}
        {...(surface === "desktop" ? headerDragProps : undefined)}
      >
        {surface === "phone" ? (
          inBlocks ? (
            <button
              type="button"
              className="ch-ico"
              aria-label="채팅으로"
              onClick={() => setPanel("list")}
            >
              <ChevronLeftIcon size={headerIconSize} />
            </button>
          ) : (
            <button
              ref={menuButtonRef}
              type="button"
              className="ch-ico"
              aria-label="메뉴"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              data-testid="phone-menu-button"
              onClick={onOpenMenu}
            >
              <MenuIcon size={20} />
            </button>
          )
        ) : (
          inBlocks && (
            <button
              type="button"
              className="ch-ico"
              aria-label="채팅으로"
              onClick={() => setPanel("list")}
            >
              <ChevronLeftIcon size={headerIconSize} />
            </button>
          )
        )}

        <h3 className="ch-header-title">{inBlocks ? "차단 목록" : "채팅"}</h3>
        <span className="ch-on num" data-hidden={inBlocks ? "true" : undefined}>
          {onlineCount}명 접속
        </span>

        {!inBlocks && (
          <>
            {!isOperator && signedIn && (
              <button
                type="button"
                className="ch-ico ch-ico-quiet"
                aria-label="차단 목록"
                title="차단 목록"
                onClick={() => {
                  setOverlay({ kind: "none" });
                  setActiveToolsMsgId(null);
                  setPanel("blocks");
                }}
              >
                <BanIcon size={headerIconSize} />
              </button>
            )}
            <button
              type="button"
              className="ch-ico ch-ico-quiet"
              aria-label={chatBadgeMuted ? "새 채팅 표시 켜기" : "새 채팅 표시 끄기"}
              title={chatBadgeMuted ? "새 채팅 표시 켜기" : "새 채팅 표시 끄기"}
              aria-pressed={chatBadgeMuted}
              onClick={() => setChatBadgeMuted(!chatBadgeMuted)}
            >
              {chatBadgeMuted ? (
                <BellOffIcon size={headerIconSize} />
              ) : (
                <BellIcon size={headerIconSize} />
              )}
            </button>
          </>
        )}

        {surface === "desktop" && onClose && (
          <button
            type="button"
            className="ch-ico"
            aria-label="채팅 창 닫기"
            title="닫기 (Esc)"
            onClick={onClose}
          >
            <CloseIcon size={14} />
          </button>
        )}
      </header>

      <div className="ch-body">
        {inBlocks ? (
          <ChatBlockList
            isPending={mutesQuery.isPending}
            isError={mutesQuery.isError}
            mutes={mutesQuery.data?.mutes ?? []}
            onRetry={() => void mutesQuery.refetch()}
            onUnblock={(accountId, displayName) => void handleUnblock(accountId, displayName)}
          />
        ) : (
          <>
            <div className="ch-scroll">
              <div
                ref={attachList}
                className="ch-list"
                role="log"
                aria-label="채팅 대화"
                onScroll={handleListScroll}
                onClick={() => {
                  if (activeToolsMsgId !== null) setActiveToolsMsgId(null);
                }}
              >
                {chatQuery.isPending ? (
                  <Skeleton label="채팅을 불러오는 중" shape="row" rows={5} />
                ) : chatQuery.isLoadingError ? (
                  <ErrorState
                    message="채팅을 불러오지 못했습니다"
                    retry={() => void chatQuery.refetch()}
                  />
                ) : timeline.length === 0 ? (
                  <EmptyState title="아직 대화가 없습니다">
                    $005930 또는 $삼성전자처럼 종목을 언급할 수 있습니다.
                  </EmptyState>
                ) : (
                  timeline.map((entry) =>
                    entry.kind === "divider" ? (
                      <div key={entry.id} className="ch-day num" data-divider-kind={entry.variant}>
                        {entry.label}
                      </div>
                    ) : (
                      <ChatMessageGroup
                        key={entry.id}
                        group={entry}
                        signedIn={signedIn}
                        isOperator={isOperator}
                        activeToolsMsgId={activeToolsMsgId}
                        overlayMsgId={overlayMsgId}
                        symbolQuotes={symbolQuotes}
                        onToggleTools={(msgId) =>
                          setActiveToolsMsgId((prev) => (prev === msgId ? null : msgId))
                        }
                        onVote={(msg, isOwn) => void handleVote(msg, isOwn)}
                        onReply={startReply}
                        onOpenProfile={({ group, anchor }) => {
                          if (group.accountId === null) return;
                          setActiveToolsMsgId(null);
                          setOverlay({
                            kind: "profile",
                            target: {
                              accountId: group.accountId,
                              authorName: group.authorName,
                              authorIsOperator: group.authorIsOperator,
                              level: group.authorLevel,
                            },
                            reportMessage: group.messages[group.messages.length - 1]!,
                            anchor,
                          });
                        }}
                        onOpenMention={openMentioned}
                        onOpenMenu={(menuState) => setOverlay({ kind: "menu", ...menuState })}
                      />
                    ),
                  )
                )}
              </div>
              {callsAway.length > 0 && (
                <button
                  type="button"
                  className="ch-called"
                  onClick={() => void jumpToCall(callsAway[callsAway.length - 1]!)}
                >
                  나를 부른 말 <span className="num">{callsAway.length}</span>
                </button>
              )}
            </div>

            <ChatComposer
              ref={composerRef}
              signedIn={signedIn}
              speakers={speakers}
              replyTarget={replyTarget}
              inputRef={inputRef}
              onCancelReply={() => setReplyTarget(null)}
              onSent={handleSent}
            />
          </>
        )}

        {toast !== null && (
          <div className="ch-toast" role="status" data-testid="chat-toast">
            <span className="ch-toast-text">{toast.text}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                className="ch-toast-action"
                onClick={() => {
                  const fn = toast.onAction;
                  setToast(null);
                  fn?.();
                }}
              >
                {toast.actionLabel}
              </button>
            )}
          </div>
        )}
      </div>

      <ChatOverlays
        surface={surface}
        overlay={overlay}
        signedIn={signedIn}
        isOperator={isOperator}
        currentAccountId={currentAccountId}
        onChangeOverlay={setOverlay}
        onDeleteOwn={handleDeleteMessage}
        onConfirmDelete={handleDeleteMessage}
        onReport={handleReport}
        onBlock={handleBlock}
        onCall={(accountId, authorName) => composerRef.current?.call(accountId, authorName)}
        onSanction={handleSanction}
        onLiftSanction={handleLiftSanction}
      />
    </div>
  );
}
