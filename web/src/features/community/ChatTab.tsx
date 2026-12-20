import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ChatMessageItem,
  deleteChatMessage,
  fetchChatMessages,
  formatCommunityTime,
  muteAccount,
  reportContent,
  sendChatMessage,
} from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { liveClient } from "./liveClient";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import { RichSymbolText } from "./SymbolChip";

const CHAT_MAX_LENGTH = 300;
const CHAT_COOLDOWN_MS = 3000;
const CHAT_DELETE_WINDOW_MS = 120_000;

export function ChatTab() {
  const queryClient = useQueryClient();
  const account = useAccountStore((s) => s.status);
  const signedIn = account?.state === "signed_in";
  const currentAccountId = account?.state === "signed_in" ? account.accountId : null;
  const nickname = useResolvedNickname();
  const showToast = useSelectionStore((s) => s.showToast);
  const clearUnreadChat = useCommPanelStore((s) => s.clearUnreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const setChatBadgeMuted = useCommPanelStore((s) => s.setChatBadgeMuted);

  const [liveMessages, setLiveMessages] = useState<readonly ChatMessageItem[]>([]);
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [mutedAccounts, setMutedAccounts] = useState<ReadonlySet<string>>(() => new Set());
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState(0);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const pendingSend = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    clearUnreadChat();
  }, [clearUnreadChat]);

  const chatQuery = useQuery({
    queryKey: ["community", "chat"],
    queryFn: ({ signal }) => fetchChatMessages({ limit: 50 }, signal),
    staleTime: 10_000,
  });

  useEffect(() => {
    return liveClient.subscribe((event) => {
      if (event.type === "chat") {
        setLiveMessages((prev) => (prev.some((m) => m.id === event.message.id) ? prev : [...prev, event.message]));
      } else if (event.type === "chat_deleted") {
        setDeletedIds((prev) => {
          const next = new Set(prev);
          next.add(event.id);
          return next;
        });
      }
    });
  }, []);

  const messages = useMemo(() => {
    const map = new Map<number, ChatMessageItem>();
    for (const msg of chatQuery.data?.messages ?? []) {
      map.set(msg.id, msg);
    }
    for (const msg of liveMessages) {
      map.set(msg.id, msg);
    }
    return Array.from(map.values())
      .filter((msg) => !msg.hidden && !deletedIds.has(msg.id) && (msg.accountId === null || !mutedAccounts.has(msg.accountId)))
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
  }, [chatQuery.data?.messages, deletedIds, liveMessages, mutedAccounts]);

  useEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const performSend = async () => {
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    if ([...trimmed].length > CHAT_MAX_LENGTH) {
      setError(`채팅은 ${CHAT_MAX_LENGTH}자 이내로 입력해 주세요`);
      return;
    }
    const now = Date.now();
    const waitMs = CHAT_COOLDOWN_MS - (now - lastSentAt);
    if (waitMs > 0) {
      const waitSec = Math.ceil(waitMs / 1000);
      setError(`채팅은 3초 간격으로 보낼 수 있습니다 (${waitSec}초 후 다시 시도)`);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await sendChatMessage(trimmed);
      setLastSentAt(Date.now());
      setBody("");
      setLiveMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
    } catch (err) {
      if (err instanceof ApiRequestError && (err.code === "rate_limited" || err.reason === "rate_limited")) {
        setError("채팅은 3초 간격으로 보낼 수 있습니다");
      } else {
        setError(err instanceof ApiRequestError ? err.message : "메시지를 보내지 못했습니다");
      }
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!signedIn) {
      setError("로그인이 필요합니다");
      return;
    }
    if (!body.trim()) return;
    if (nickname === null) {
      pendingSend.current = true;
      setNickDialogOpen(true);
      return;
    }
    void performSend();
  };

  const handleDelete = async (id: number) => {
    try {
      await deleteChatMessage(id);
      setDeletedIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ["community", "chat"] });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "메시지를 삭제하지 못했습니다", { tone: "error" });
    }
  };

  const handleMute = async (accountId: string, authorName: string) => {
    try {
      await muteAccount(accountId);
      setMutedAccounts((prev) => {
        const next = new Set(prev);
        next.add(accountId);
        return next;
      });
      showToast(`${authorName} 님의 메시지를 숨겼습니다`, { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "숨기기에 실패했습니다", { tone: "error" });
    }
  };

  const handleReport = async (id: number) => {
    try {
      await reportContent({ targetKind: "chat", targetId: String(id), reason: "부적절한 채팅" });
      showToast("신고가 접수되었습니다", { tone: "info" });
    } catch (err) {
      showToast(err instanceof ApiRequestError ? err.message : "신고를 접수하지 못했습니다", { tone: "error" });
    }
  };

  const nowMs = Date.now();

  return (
    <div className="comm-tab-body">
      <div className="comm-chat-subbar">
        <span className="comm-chat-online num">
          전체 방 · 접속 {chatQuery.data?.onlineCount ?? 0}명
        </span>
        <button
          type="button"
          className="btn-ghost btn-sm"
          aria-pressed={chatBadgeMuted}
          onClick={() => setChatBadgeMuted(!chatBadgeMuted)}
        >
          {chatBadgeMuted ? "배지 꺼짐" : "배지 켜짐"}
        </button>
      </div>

      <div ref={listRef} className="comm-chat-list">
        {chatQuery.isPending ? (
          <Skeleton label="채팅을 불러오는 중" shape="row" rows={5} />
        ) : chatQuery.isError ? (
          <ErrorState message="채팅을 불러오지 못했습니다" retry={() => void chatQuery.refetch()} />
        ) : messages.length === 0 ? (
          <EmptyState title="아직 대화가 없습니다">
            $005930 또는 $삼성전자처럼 종목을 언급할 수 있습니다.
          </EmptyState>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.isMine || (currentAccountId !== null && msg.accountId === currentAccountId);
            const canDelete = isOwn && nowMs - msg.createdAtMs <= CHAT_DELETE_WINDOW_MS;
            return (
              <div key={msg.id} className="comm-chat-msg">
                <div className="comm-item-meta">
                  <span className="comm-author">{msg.authorName}</span>
                  {msg.authorIsOperator && <span className="comm-op-badge">운영</span>}
                  <span className="comm-time num">{formatCommunityTime(msg.createdAtMs, nowMs)}</span>
                  <div className="comm-meta-spacer" />
                  <div className="comm-chat-hover-actions">
                    {canDelete && (
                      <button
                        type="button"
                        className="comm-inline-action"
                        onClick={() => void handleDelete(msg.id)}
                      >
                        삭제
                      </button>
                    )}
                    {!isOwn && signedIn && (
                      <>
                        <button
                          type="button"
                          className="comm-inline-action"
                          onClick={() => void handleReport(msg.id)}
                        >
                          신고
                        </button>
                        {msg.accountId !== null && (
                          <button
                            type="button"
                            className="comm-inline-action"
                            onClick={() => void handleMute(msg.accountId!, msg.authorName)}
                          >
                            차단
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <p className="comm-chat-text">
                  <RichSymbolText text={msg.body} />
                </p>
              </div>
            );
          })
        )}
      </div>

      <form className="comm-chat-composer" onSubmit={handleSubmit}>
        <div className="comm-chat-input-row">
          <input
            type="text"
            className="ui-field comm-chat-input"
            value={body}
            disabled={!signedIn}
            aria-label="채팅 메시지"
            placeholder={signedIn ? "메시지 입력 ($종목명 / $005930)" : "로그인 후 채팅할 수 있습니다"}
            onChange={(event) => {
              setBody(event.target.value);
              if (error !== null) setError(null);
            }}
          />
          <button type="submit" className="btn-primary btn-sm" disabled={!signedIn || sending || body.trim() === ""}>
            전송
          </button>
        </div>
        <div className="comm-chat-foot">
          <span className="comm-char-count num">
            {[...body].length}/{CHAT_MAX_LENGTH}
          </span>
          {error !== null && <span role="alert" className="comm-field-error">{error}</span>}
        </div>
      </form>

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => {
          pendingSend.current = false;
          setNickDialogOpen(false);
        }}
        onSaved={() => {
          setNickDialogOpen(false);
          if (pendingSend.current) {
            pendingSend.current = false;
            void performSend();
          }
        }}
      />
    </div>
  );
}
