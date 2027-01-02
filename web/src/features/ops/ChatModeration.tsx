import { type ReactNode, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchOpsChatDetail, formatCommunityTime, type OpsChatMessage } from "../../api/community";
import { SlidingPlate } from "../overlay/PagePlate";
import { ErrorState, Skeleton } from "../overlay/State";
import { OPS_CHAT_KEY, useOpsChat } from "./communityQueries";
import { ClearChatButton, EraseChatButton } from "./EraseChatButton";
import { SplitRow, SplitView } from "./SplitView";

const SEARCH_DELAY_MS = 250;
const MAX_CHECKED = 200;
const NOTHING_CHECKED: ReadonlySet<number> = new Set();

const textOf = (message: OpsChatMessage) => message.body || (message.image ? "그림" : "(내용 없음)");

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function ChatDetail({ message, onErased }: { readonly message: OpsChatMessage; onErased(): void }) {
  const detailQuery = useQuery({
    queryKey: [...OPS_CHAT_KEY, "detail", message.id],
    queryFn: ({ signal }) => fetchOpsChatDetail(message.id, signal),
  });
  const conversation = detailQuery.data?.conversation ?? [message];
  return (
    <article className="ops-message">
      <div>
        <h2 className="page-part-title ops-pane-title">{message.authorName}의 메시지</h2>
        <p className="ops-note num">
          {formatCommunityTime(message.createdAtMs)}
          {message.reportCount > 0 && `, 신고 ${message.reportCount}건`}
        </p>
      </div>
      <ol className="ops-talk" aria-label="앞뒤 대화">
        {conversation.map((item) => (
          <li key={item.id} aria-current={item.id === message.id ? "true" : undefined}>
            <strong>{item.authorName}</strong>
            <span>{textOf(item)}</span>
            <small className="num">{formatCommunityTime(item.createdAtMs)}</small>
          </li>
        ))}
      </ol>
      {detailQuery.isError && <p role="alert" className="ops-error">앞뒤 대화를 불러오지 못했습니다</p>}
      {message.image && <img className="ops-image" src={message.image.url} alt="채팅에 올린 그림" />}
      <div className="ops-actions">
        <EraseChatButton label="메시지 삭제" title="메시지를 지울까요?" className="btn-danger" scope={{ kind: "messages", ids: [message.id] }} onErased={onErased} />
        {message.accountId !== null && (
          <EraseChatButton
            label={detailQuery.data === undefined ? "이 사람 메시지 모두 삭제" : `이 사람 메시지 모두 삭제 (${detailQuery.data.authorMessageCount})`}
            title={`${message.authorName}의 메시지를 모두 지울까요?`}
            className="btn"
            scope={{ kind: "author", accountId: message.accountId }}
            onErased={onErased}
          />
        )}
      </div>
    </article>
  );
}

export function ChatModeration({ viewSwitch }: { readonly viewSwitch: ReactNode }) {
  const [text, setText] = useState("");
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [checked, setChecked] = useState(NOTHING_CHECKED);
  const [opened, setOpened] = useState(false);
  const searched = useSettled(text.trim());
  const chatQuery = useOpsChat(searched);

  const messages = chatQuery.data?.pages.flatMap((page) => page.messages) ?? [];
  const message = messages.find((item) => item.id === pickedId) ?? messages[0] ?? null;
  if (pickedId === null && message !== null) setPickedId(message.id);
  const checkedIds = messages.filter((item) => checked.has(item.id)).map((item) => item.id);

  const toggle = (id: number) => {
    const next = new Set(checkedIds);
    if (!next.delete(id)) next.add(id);
    setChecked(next);
  };
  const afterErase = () => {
    setChecked(NOTHING_CHECKED);
    setOpened(false);
  };

  const rows = chatQuery.isPending ? (
    <Skeleton label="채팅을 불러오는 중" shape="row" rows={5} />
  ) : chatQuery.isError && messages.length === 0 ? (
    <ErrorState message="채팅을 불러오지 못했습니다" retry={() => void chatQuery.refetch()} />
  ) : messages.length === 0 ? (
    <p className="ops-none">{searched === "" ? "채팅이 없습니다" : "찾는 메시지가 없습니다"}</p>
  ) : (
    <>
      <ul className="ops-rows" aria-label="채팅 메시지">
        <SlidingPlate as="li" soft />
        {messages.map((item) => (
          <SplitRow
            key={item.id}
            title={textOf(item)}
            state={item.reportCount > 0 ? `신고 ${item.reportCount}건` : ""}
            tone="warn"
            detail={item.authorName}
            aside={formatCommunityTime(item.createdAtMs)}
            current={item.id === message?.id}
            lead={
              <label className="ops-check">
                <input
                  type="checkbox"
                  aria-label={`${item.authorName}: ${textOf(item)} 고르기`}
                  checked={checked.has(item.id)}
                  disabled={!checked.has(item.id) && checkedIds.length >= MAX_CHECKED}
                  onChange={() => toggle(item.id)}
                />
              </label>
            }
            onSelect={() => {
              setPickedId(item.id);
              setOpened(true);
            }}
          />
        ))}
      </ul>
      {chatQuery.hasNextPage && (
        <button type="button" className="btn ops-more" disabled={chatQuery.isFetchingNextPage} onClick={() => void chatQuery.fetchNextPage()}>
          이전 메시지 더 보기
        </button>
      )}
    </>
  );

  return (
    <SplitView
      opened={opened}
      onBack={() => setOpened(false)}
      list={
        <>
          <div className="ops-filter">
            {viewSwitch}
            {checkedIds.length > 0 ? (
              <EraseChatButton
                key="checked"
                label={`고른 ${checkedIds.length}건 삭제`}
                title="고른 메시지를 지울까요?"
                className="btn-danger btn-sm"
                scope={{ kind: "messages", ids: checkedIds }}
                onErased={afterErase}
              />
            ) : (
              <ClearChatButton key="clear" onErased={afterErase} />
            )}
          </div>
          <input type="search" className="ui-field ops-search" value={text} placeholder="이름이나 내용으로 찾기" aria-label="이름이나 내용으로 찾기" onChange={(event) => setText(event.target.value)} />
          {rows}
        </>
      }
      detail={message === null ? <p className="ops-none">고른 메시지가 없습니다</p> : <ChatDetail key={message.id} message={message} onErased={afterErase} />}
    />
  );
}
