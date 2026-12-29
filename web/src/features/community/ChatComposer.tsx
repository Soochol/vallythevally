import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
  lazy,
  Suspense,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { type ChatMessageItem, sendChatMessage, uploadCommunityImage } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { CloseIcon, Icon } from "../../ui/icons";
import { useLayerEscape } from "../../ui/Popover";
import type { Box } from "../capture/box";
import { CaptureButton } from "../capture/CaptureButton";
import { type ChatPicture, encodePicture, fileOf, pictureOfFile } from "../capture/chatPicture";
import { tuckChat } from "../capture/landPicture";
import { PictureCard } from "../capture/PictureCard";
import { useFileDrop } from "../capture/useFileDrop";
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

const PictureEditor = lazy(() => import("../capture/PictureEditor").then((module) => ({ default: module.PictureEditor })));

const CHAT_MAX_LENGTH = 300;
const CHAT_COOLDOWN_MS = 3000;
const NEWEST_SPEAKER = { query: "", index: 0 };

interface AttachedPicture {
  readonly picture: ChatPicture;
  readonly from: Box | null;
}

interface EditedPicture {
  readonly picture: ChatPicture;
  readonly grabbed: boolean;
}

const withSymbol = (body: string, picture: ChatPicture | null): string =>
  picture === null || !picture.tagsSymbol || picture.symbolToken === null || body.split(/\s/).includes(picture.symbolToken)
    ? body
    : `${body} ${picture.symbolToken}`.trim();

export interface ChatComposerHandle {
  call(accountId: string, name: string): void;
}

export interface ChatComposerProps {
  readonly ref?: Ref<ChatComposerHandle>;
  readonly surface: "desktop" | "phone";
  readonly signedIn: boolean;
  readonly replyTarget: ChatMessageItem | null;
  readonly speakers: readonly ChatSpeaker[];
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly onCancelReply: () => void;
  readonly onSent: (message: ChatMessageItem) => void;
}

export function ChatComposer({
  ref,
  surface,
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
  const [attached, setAttached] = useState<AttachedPicture | null>(null);
  const [edited, setEdited] = useState<EditedPicture | null>(null);
  const sendRef = useRef<HTMLDivElement>(null);
  const uploaded = useRef<{ readonly picture: ChatPicture; readonly id: string } | null>(null);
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

  const attach = (picture: ChatPicture, from: Box | null) => {
    setAttached({ picture, from });
    setError(null);
    inputRef.current?.focus({ preventScroll: true });
  };

  const attachFile = async (file: File) => {
    if (sending) return;
    try {
      attach(await pictureOfFile(file), null);
    } catch {
      setError("그림을 읽지 못했습니다. PNG, JPEG, WEBP 그림을 넣어 주세요");
    }
  };

  const dropping = useFileDrop(sendRef, signedIn && edited === null, (file) => void attachFile(file));

  const closeEditor = () => {
    if (edited?.grabbed) tuckChat(sendRef.current, false);
    setEdited(null);
  };

  const uploadPicture = async (picture: ChatPicture): Promise<string> => {
    if (uploaded.current?.picture === picture) return uploaded.current.id;
    const { id } = await uploadCommunityImage(await encodePicture(picture));
    uploaded.current = { picture, id };
    return id;
  };

  const performSend = async () => {
    const wire = draftToWire(draft);
    const picture = attached?.picture ?? null;
    const body = withSymbol(wire.body, picture);
    const { mentions } = wire;
    if ((!body && picture === null) || sending) return;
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
      const imageId = picture === null ? null : await uploadPicture(picture);
      const res = await sendChatMessage(body, targetReplyId, mentions, imageId);
      uploaded.current = null;
      setAttached(null);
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
    if (nothingToSend) return;
    if (nickname === null) {
      pendingSend.current = true;
      setNickDialogOpen(true);
      return;
    }
    void performSend();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "Enter" && !listOpen) {
      event.preventDefault();
      if (!sending) event.currentTarget.form?.requestSubmit();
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

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const file = fileOf(event.clipboardData);
    if (file === null) return;
    event.preventDefault();
    void attachFile(file);
  };

  const nothingToSend = draft.text.trim() === "" && attached === null;

  return (
    <>
      {dropping && <div className="cap-drop">여기에 놓으세요</div>}
      <div ref={sendRef} className="ch-send">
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
              {replyTarget.authorName} 님에게 답장 · {stripDollarPrefix(replyTarget.body) || "그림"}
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
        {attached !== null && (
          <PictureCard
            picture={attached.picture}
            from={attached.from}
            busy={sending}
            onChange={(picture) => setAttached({ ...attached, picture })}
            onEdit={() => setEdited({ picture: attached.picture, grabbed: false })}
            onRemove={() => setAttached(null)}
          />
        )}
        <form className="ch-send-form" onSubmit={handleSubmit}>
          <CaptureButton
            surface={surface}
            disabled={!signedIn || sending}
            onTake={attach}
            onGrab={(picture) => setEdited({ picture, grabbed: true })}
            onFile={(file) => void attachFile(file)}
            onFail={setError}
          />
          <textarea
            ref={inputRef}
            rows={1}
            enterKeyHint="send"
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
            onPaste={handlePaste}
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
            aria-label="전송"
            disabled={!signedIn || sending || nothingToSend}
          >
            {surface === "phone" ? "전송" : <Icon size={16} strokeWidth={2} path="M12 19V5M6 11l6-6 6 6" />}
          </button>
        </form>
        {error !== null && (
          <p role="alert" className="ch-send-error">
            {error}
          </p>
        )}
      </div>

      {edited !== null && (
        <Suspense fallback={null}>
          <PictureEditor
            picture={edited.picture}
            startWithCrop={edited.grabbed}
            onClose={closeEditor}
            onDone={(picture) => {
              attach(picture, null);
              setEdited(null);
            }}
          />
        </Suspense>
      )}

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
