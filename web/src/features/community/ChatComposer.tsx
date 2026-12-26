import {
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { type ChatMessageItem, sendChatMessage } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { CloseIcon } from "../../ui/icons";
import { useLayerEscape } from "../../ui/Popover";
import {
  activeCallQuery,
  calledPeople,
  chatDraftReducer,
  draftToWire,
  EMPTY_DRAFT,
  matchesCallQuery,
  MAX_CALLED_PEOPLE,
  placeCall,
} from "./chatDraft";
import { ChatMentionList, chatMentionOptionId } from "./ChatMentionList";
import type { ChatSpeaker } from "./chatModel";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import { stripDollarPrefix } from "./SymbolChip";

const CHAT_MAX_LENGTH = 300;
const CHAT_COOLDOWN_MS = 3000;
const NEWEST_SPEAKER = { query: "", index: 0 };

export interface ChatComposerHandle {
  call(accountId: string, name: string): void;
}

export interface ChatComposerProps {
  readonly ref?: Ref<ChatComposerHandle>;
  readonly signedIn: boolean;
  readonly replyTarget: ChatMessageItem | null;
  readonly speakers: readonly ChatSpeaker[];
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onCancelReply: () => void;
  readonly onSent: (message: ChatMessageItem) => void;
}

export function ChatComposer({
  ref,
  signedIn,
  replyTarget,
  speakers,
  inputRef,
  onCancelReply,
  onSent,
}: ChatComposerProps) {
  const nickname = useResolvedNickname();
  const [draft, dispatch] = useReducer(chatDraftReducer, EMPTY_DRAFT);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [choice, setChoice] = useState(NEWEST_SPEAKER);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState(0);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);
  const pendingSend = useRef(false);
  const pendingCaret = useRef<number | null>(null);
  const listId = useId();

  const callQuery = focused ? activeCallQuery(draft, caret) : null;
  const options =
    callQuery !== null && callQuery.from !== dismissedAt
      ? speakers.filter((speaker) => matchesCallQuery(speaker.name, callQuery.query))
      : [];
  const listOpen = options.length > 0;
  const choiceKey = callQuery === null ? "" : `${callQuery.from}:${callQuery.query}`;
  const activeIndex = choice.query === choiceKey ? Math.min(choice.index, options.length - 1) : 0;
  const chooseIndex = (index: number) => setChoice({ query: choiceKey, index });

  useLayerEscape(listOpen, () => setDismissedAt(callQuery!.from));

  const call = (accountId: string, name: string, from: number, to: number) => {
    const insert = { accountId, name, from, to };
    pendingCaret.current = placeCall(draft, insert).caret;
    setCaret(pendingCaret.current);
    dispatch({ type: "call", ...insert });
    setDismissedAt(null);
    setError(null);
  };

  useLayoutEffect(() => {
    const input = inputRef.current;
    const next = pendingCaret.current;
    if (input === null || next === null) return;
    pendingCaret.current = null;
    input.focus();
    input.setSelectionRange(next, next);
  }, [draft, inputRef]);

  useImperativeHandle(ref, () => ({
    call: (accountId, name) => {
      const from = inputRef.current?.selectionStart ?? draft.text.length;
      call(accountId, name, from, inputRef.current?.selectionEnd ?? from);
    },
  }));

  const pick = (speaker: ChatSpeaker) => {
    if (callQuery !== null) call(speaker.accountId, speaker.name, callQuery.from, callQuery.to);
  };

  const performSend = async () => {
    const { body, mentions } = draftToWire(draft);
    if (!body || sending) return;
    if ([...body].length > CHAT_MAX_LENGTH) {
      setError(`채팅은 ${CHAT_MAX_LENGTH}자 이내로 입력해 주세요`);
      return;
    }
    if (calledPeople(draft) > MAX_CALLED_PEOPLE) {
      setError(`한 메시지에서는 ${MAX_CALLED_PEOPLE}명까지 부를 수 있습니다`);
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
      const res = await sendChatMessage(body, targetReplyId, mentions);
      setLastSentAt(Date.now());
      dispatch({ type: "clear" });
      setDismissedAt(null);
      setCaret(0);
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
    if (!draft.text.trim()) return;
    if (nickname === null) {
      pendingSend.current = true;
      setNickDialogOpen(true);
      return;
    }
    void performSend();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (!listOpen) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      chooseIndex((activeIndex + step + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(options[activeIndex]!);
    }
  };

  return (
    <>
      <div className="ch-send">
        {listOpen && (
          <ChatMentionList
            id={listId}
            speakers={options}
            activeIndex={activeIndex}
            onActivate={chooseIndex}
            onPick={pick}
          />
        )}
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
            value={draft.text}
            disabled={!signedIn}
            role="combobox"
            aria-label="채팅 메시지"
            aria-autocomplete="list"
            aria-expanded={listOpen}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen ? chatMentionOptionId(listId, activeIndex) : undefined}
            autoComplete="off"
            placeholder={signedIn ? "메시지 입력 ($종목명)" : "로그인 후 채팅할 수 있습니다"}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyDown={handleKeyDown}
            onChange={(event) => {
              const text = event.target.value;
              const at = event.target.selectionStart ?? text.length;
              dispatch({ type: "edit", text, caret: at });
              setCaret(at);
              setChoice(NEWEST_SPEAKER);
              if (activeCallQuery({ text, mentions: [] }, at)?.from !== dismissedAt) setDismissedAt(null);
              if (error !== null) setError(null);
            }}
          />
          <button
            type="submit"
            className="ch-send-btn"
            disabled={!signedIn || sending || draft.text.trim() === ""}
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
