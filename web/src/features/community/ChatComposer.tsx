import { type FormEvent, type RefObject, useRef, useState } from "react";
import { type ChatMessageItem, sendChatMessage } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { CloseIcon } from "../../ui/icons";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import { stripDollarPrefix } from "./SymbolChip";

const CHAT_MAX_LENGTH = 300;
const CHAT_COOLDOWN_MS = 3000;

export interface ChatComposerProps {
  readonly signedIn: boolean;
  readonly replyTarget: ChatMessageItem | null;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onCancelReply: () => void;
  readonly onSent: (message: ChatMessageItem) => void;
}

export function ChatComposer({
  signedIn,
  replyTarget,
  inputRef,
  onCancelReply,
  onSent,
}: ChatComposerProps) {
  const nickname = useResolvedNickname();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState(0);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const pendingSend = useRef(false);

  const performSend = async () => {
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    if ([...trimmed].length > CHAT_MAX_LENGTH) {
      setError(`채팅은 ${CHAT_MAX_LENGTH}자 이내로 입력해 주세요`);
      return;
    }
    const waitMs = CHAT_COOLDOWN_MS - (Date.now() - lastSentAt);
    if (waitMs > 0) {
      const waitSec = Math.ceil(waitMs / 1000);
      setError(`채팅은 3초 간격으로 보낼 수 있습니다 (${waitSec}초 후 다시 시도)`);
      return;
    }
    setSending(true);
    setError(null);
    const targetReplyId = replyTarget?.id ?? null;
    try {
      const res = await sendChatMessage(trimmed, targetReplyId);
      setLastSentAt(Date.now());
      setBody("");
      onSent(res.message);
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.code === "rate_limited" || err.reason === "rate_limited")
      ) {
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

  return (
    <>
      <div className="ch-send">
        {replyTarget !== null && (
          <div className="ch-re" data-testid="chat-reply-preview">
            <span className="ch-re-text">
              {replyTarget.authorName} 님에게 답장 · {stripDollarPrefix(replyTarget.body)}
            </span>
            <button
              type="button"
              className="ch-ico ch-re-cancel"
              aria-label="답장 취소"
              onClick={onCancelReply}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        )}
        <form className="ch-send-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            className="ch-send-input"
            value={body}
            disabled={!signedIn}
            aria-label="채팅 메시지"
            placeholder={signedIn ? "메시지 입력 ($종목명)" : "로그인 후 채팅할 수 있습니다"}
            onChange={(event) => {
              setBody(event.target.value);
              if (error !== null) setError(null);
            }}
          />
          <button
            type="submit"
            className="ch-send-btn"
            disabled={!signedIn || sending || body.trim() === ""}
          >
            전송
          </button>
        </form>
        {error !== null && (
          <p role="alert" className="ch-send-error">
            {error}
          </p>
        )}
      </div>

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
    </>
  );
}
