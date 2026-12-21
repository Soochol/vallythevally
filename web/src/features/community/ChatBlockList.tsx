import type { MutedAccountItem } from "../../api/community";
import { ErrorState, Skeleton } from "../overlay/State";
import { ChatAvatar } from "./ChatAvatar";
import { formatBlockedDateKst } from "./chatModel";

export interface ChatBlockListProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly mutes: readonly MutedAccountItem[];
  readonly onRetry: () => void;
  readonly onUnblock: (accountId: string, displayName: string) => void;
}

export function ChatBlockList({
  isPending,
  isError,
  mutes,
  onRetry,
  onUnblock,
}: ChatBlockListProps) {
  return (
    <div className="ch-block" data-testid="chat-block-list">
      <p className="ch-block-note">
        차단한 사람의 채팅, 글, 댓글은 보이지 않습니다. 상대에게는 알리지 않습니다.
      </p>
      {isPending ? (
        <Skeleton label="차단 목록을 불러오는 중" shape="row" rows={3} />
      ) : isError ? (
        <ErrorState message="차단 목록을 불러오지 못했습니다" retry={onRetry} />
      ) : mutes.length === 0 ? (
        <div className="ch-brow-empty">차단한 사람이 없습니다</div>
      ) : (
        mutes.map((item) => (
          <div key={item.accountId} className="ch-brow" data-testid="chat-block-row">
            <ChatAvatar
              accountId={item.accountId}
              level={item.level ?? null}
              showLevelPill
              size="sm"
              edge="overlay"
            />
            <div className="ch-brow-meta">
              <strong className="ch-brow-name">{item.displayName}</strong>
              <span className="ch-brow-date num">{formatBlockedDateKst(item.createdAtMs)}</span>
            </div>
            <button
              type="button"
              className="btn btn-sm ch-unblock-btn"
              onClick={() => onUnblock(item.accountId, item.displayName)}
            >
              차단 풀기
            </button>
          </div>
        ))
      )}
    </div>
  );
}
