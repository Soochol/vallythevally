import { type MouseEvent, useLayoutEffect, useMemo, useRef } from "react";
import type { ChatAuthorSanctionItem, ChatMessageItem } from "../../api/community";
import { formatPercent } from "../../lib/format";
import { MoreIcon, ReplyIcon, ThumbsUpIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { ExpectedMark } from "../phone-ui/PhoneStockRow";
import { ChatAvatar } from "./ChatAvatar";
import { ChatImage } from "./ChatImage";
import { focusMessageTools, useChatSelfDeleteOpen } from "./chatDeleteWindow";
import {
  type ChatGroupItem,
  formatChatClockKst,
  sanctionDurationLabel,
  splitBodyByMentions,
} from "./chatModel";
import { parseSymbolMentions, stripDollarPrefix } from "./SymbolChip";
import { chatMentionKey, type ResolvedChatSymbol } from "./useChatSymbolQuotes";

function ChatBody({
  message,
  symbolQuotes,
  onOpenMention,
}: {
  readonly message: ChatMessageItem;
  readonly symbolQuotes: ReadonlyMap<string, ResolvedChatSymbol>;
  readonly onOpenMention: (accountId: string, name: string, anchor: HTMLElement) => void;
}) {
  const parts = useMemo(() => splitBodyByMentions(message.body, message.mentions), [message.body, message.mentions]);

  return (
    <>
      {parts.map((part, index) =>
        part.kind === "text" ? (
          <ChatRichText key={index} text={part.text} symbolQuotes={symbolQuotes} />
        ) : (
          <button
            key={index}
            type="button"
            className="ch-call"
            onClick={(event) => {
              event.stopPropagation();
              onOpenMention(part.accountId, part.text.replace(/^@/, ""), event.currentTarget);
            }}
          >
            {part.text}
          </button>
        ),
      )}
    </>
  );
}

function ChatRichText({
  text,
  symbolQuotes,
}: {
  readonly text: string;
  readonly symbolQuotes: ReadonlyMap<string, ResolvedChatSymbol>;
}) {
  const sendSymbol = useSendSymbol();
  const segments = useMemo(() => parseSymbolMentions(text), [text]);

  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === "text") return <span key={index}>{segment.text}</span>;
        const resolved = symbolQuotes.get(chatMentionKey(segment));
        if (!resolved) {
          return <span key={index}>{segment.raw}</span>;
        }
        return (
          <button
            key={index}
            type="button"
            className="ch-sym"
            data-opens-chart=""
            data-symbol={resolved.info.code}
            onClick={(event) => {
              event.stopPropagation();
              sendSymbol(resolved.info);
            }}
          >
            <span>{resolved.info.name}</span>
            {resolved.changeRate !== null && (
              <span className="ch-sym-rate num" data-tone={resolved.tone}>
                {formatPercent(resolved.changeRate)}
                {resolved.expected && <ExpectedMark />}
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

function MoreButton({ onOpen }: { readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const button = buttonRef.current;
    return () => {
      if (button !== null && document.activeElement === button) focusMessageTools(button);
    };
  }, []);

  return (
    <button
      ref={buttonRef}
      type="button"
      className="ch-tool-btn"
      aria-label="더 보기"
      title="더 보기"
      onClick={onOpen}
    >
      <MoreIcon size={15} />
    </button>
  );
}

function SelfDeleteMoreButton({
  message,
  onOpen,
}: {
  readonly message: ChatMessageItem;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return useChatSelfDeleteOpen(message) ? <MoreButton onOpen={onOpen} /> : null;
}

export interface ChatMessageGroupProps {
  readonly group: ChatGroupItem;
  readonly signedIn: boolean;
  readonly isOperator: boolean;
  readonly activeToolsMsgId: number | null;
  readonly overlayMsgId: number | null;
  readonly symbolQuotes: ReadonlyMap<string, ResolvedChatSymbol>;
  readonly onToggleTools: (msgId: number) => void;
  readonly onVote: (msg: ChatMessageItem, isOwn: boolean) => void;
  readonly onReply: (msg: ChatMessageItem) => void;
  readonly onOpenProfile: (params: {
    readonly group: ChatGroupItem;
    readonly anchor: HTMLElement;
  }) => void;
  readonly onOpenMention: (accountId: string, name: string, anchor: HTMLElement) => void;
  readonly onOpenMenu: (params: {
    readonly message: ChatMessageItem;
    readonly isOwn: boolean;
    readonly activeSanction: ChatAuthorSanctionItem | null;
    readonly anchor: HTMLElement;
    readonly bubbleAnchor: HTMLElement;
  }) => void;
}

export function ChatMessageGroup({
  group,
  signedIn,
  isOperator,
  activeToolsMsgId,
  overlayMsgId,
  symbolQuotes,
  onToggleTools,
  onVote,
  onReply,
  onOpenProfile,
  onOpenMention,
  onOpenMenu,
}: ChatMessageGroupProps) {
  const lastIndex = group.messages.length - 1;
  const bubbles = group.messages.map((msg, idx) => {
    const isOwn = group.isMine;
    const isLast = idx === lastIndex;
    const isLiked = msg.voteCount > 0;
    const toolsOn = activeToolsMsgId === msg.id || overlayMsgId === msg.id;
    const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      const anchor = event.currentTarget;
      const bubbleAnchor = anchor.closest(".ch-m")?.querySelector<HTMLElement>(".ch-b") ?? anchor;
      onOpenMenu({
        message: msg,
        isOwn,
        activeSanction: group.activeSanction,
        anchor,
        bubbleAnchor,
      });
    };

    return (
      <div
        key={msg.id}
        className="ch-m"
        data-message-id={msg.id}
        data-mine={isOwn ? "true" : undefined}
        data-on={toolsOn ? "true" : undefined}
        data-calls-me={msg.callsMe ? "true" : undefined}
      >
        {msg.replyTo !== null && (
          <div className="ch-q" data-reply-status={msg.replyTo.status}>
            <ReplyIcon size={12} />
            {msg.replyTo.status === "available" ? (
              <>
                <span className="ch-q-author">{msg.replyTo.authorName}</span>
                <span className="ch-q-text">{stripDollarPrefix(msg.replyTo.excerpt)}</span>
              </>
            ) : (
              <span className="ch-q-text">볼 수 없는 메시지입니다</span>
            )}
          </div>
        )}
        <div className="ch-line">
          <div
            className="ch-b"
            data-picture={msg.image ? "" : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onToggleTools(msg.id);
            }}
          >
            {msg.image && <ChatImage image={msg.image} authorName={group.authorName} />}
            {msg.body !== "" && (
              <span className="ch-b-text">
                <ChatBody message={msg} symbolQuotes={symbolQuotes} onOpenMention={onOpenMention} />
              </span>
            )}
          </div>

          {isOwn && isLast && (
            <span className="ch-t num">{formatChatClockKst(msg.createdAtMs)}</span>
          )}

          {isLiked && (
            <button
              type="button"
              className="ch-like num"
              aria-label={`추천 ${msg.voteCount}`}
              aria-pressed={msg.voted}
              disabled={isOwn || !signedIn}
              onClick={(event) => {
                event.stopPropagation();
                onVote(msg, isOwn);
              }}
            >
              <ThumbsUpIcon size={13} />
              <span>{msg.voteCount}</span>
            </button>
          )}

          {signedIn && (
            <div className="ch-tools" onClick={(event) => event.stopPropagation()}>
              {!isOwn && (
                <button
                  type="button"
                  className="ch-tool-btn"
                  aria-label="추천"
                  title="추천"
                  aria-pressed={msg.voted}
                  onClick={() => onVote(msg, isOwn)}
                >
                  <ThumbsUpIcon size={15} />
                </button>
              )}
              <button
                type="button"
                className="ch-tool-btn"
                aria-label="답장"
                title="답장"
                onClick={() => onReply(msg)}
              >
                <ReplyIcon size={15} />
              </button>
              {isOwn && !isOperator ? (
                <SelfDeleteMoreButton message={msg} onOpen={openMenu} />
              ) : (
                (isOwn || !msg.authorIsOperator) && <MoreButton onOpen={openMenu} />
              )}
            </div>
          )}
        </div>
      </div>
    );
  });

  if (group.isMine) {
    return (
      <div className="ch-me" data-group-mine="true">
        {bubbles}
      </div>
    );
  }

  const avatar = (
    <ChatAvatar
      accountId={group.accountId}
      isOperator={group.authorIsOperator}
      level={group.authorLevel}
      showLevelPill
      size="sm"
      edge="overlay"
    />
  );

  return (
    <div className="ch-grp" data-group-author={group.accountId ?? "withdrawn"}>
      {group.accountId !== null ? (
        <button
          type="button"
          className="ch-av-btn"
          aria-label={`${group.authorName} 활동 기록 보기`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenProfile({ group, anchor: event.currentTarget });
          }}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}
      <div className="ch-col">
        <div className="ch-top">
          {group.accountId !== null ? (
            <button
              type="button"
              className="ch-name ch-name-btn"
              onClick={(event) => {
                event.stopPropagation();
                onOpenProfile({ group, anchor: event.currentTarget });
              }}
            >
              <span className="ch-name-text">{group.authorName}</span>
            </button>
          ) : (
            <span className="ch-name">{group.authorName}</span>
          )}
          {isOperator && group.activeSanction !== null && (
            <span className="ch-lim">
              제한 {sanctionDurationLabel(group.activeSanction.duration)}
            </span>
          )}
          {group.authorIsOperator && <span className="ch-op">운영</span>}
          <span className="ch-t num">{formatChatClockKst(group.messages[0].createdAtMs)}</span>
        </div>
        {bubbles}
      </div>
    </div>
  );
}
