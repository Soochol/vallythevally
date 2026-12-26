import { useLayoutEffect, useRef } from "react";
import { ChatAvatar } from "./ChatAvatar";
import type { ChatSpeaker } from "./chatModel";

export interface ChatMentionListProps {
  readonly id: string;
  readonly speakers: readonly ChatSpeaker[];
  readonly activeIndex: number;
  readonly onActivate: (index: number) => void;
  readonly onPick: (speaker: ChatSpeaker) => void;
}

export function chatMentionOptionId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

export function ChatMentionList({ id, speakers, activeIndex, onActivate, onPick }: ChatMentionListProps) {
  const listRef = useRef<HTMLUListElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    const option = list?.children[activeIndex];
    if (!list || !(option instanceof HTMLElement)) return;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
    }
  }, [activeIndex]);

  return (
    <ul ref={listRef} id={id} role="listbox" aria-label="부를 사람" className="ch-calls">
      {speakers.map((speaker, index) => (
        <li
          key={speaker.accountId}
          id={chatMentionOptionId(id, index)}
          role="option"
          aria-selected={index === activeIndex}
          className="ch-calls-option"
          onPointerDown={(event) => event.preventDefault()}
          onPointerMove={() => onActivate(index)}
          onClick={() => onPick(speaker)}
        >
          <ChatAvatar
            accountId={speaker.accountId}
            isOperator={speaker.isOperator}
            level={speaker.level}
            size="sm"
            edge="overlay"
          />
          <span className="ch-calls-name">{speaker.name}</span>
        </li>
      ))}
    </ul>
  );
}
