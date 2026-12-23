import type { MouseEvent, ReactNode } from "react";
import type { AuthorProfileTarget } from "./AuthorProfilePopover";
import { ChatAvatar } from "./ChatAvatar";
import { LevelBadge } from "./LevelBadge";

export interface CommunityAuthorMetaProps {
  readonly accountId: string | null;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly authorLevel?: number | null;
  readonly showAvatar?: boolean;
  readonly avatarButtonClassName?: string;
  readonly detail?: ReactNode;
  readonly onOpenProfile?: (target: AuthorProfileTarget) => void;
}

export function CommunityAuthorMeta({
  accountId,
  authorName,
  authorIsOperator,
  authorLevel = null,
  showAvatar = false,
  avatarButtonClassName = "board-detail-av-btn",
  detail,
  onOpenProfile,
}: CommunityAuthorMetaProps) {
  const targetId = accountId;
  const canOpen = targetId !== null && onOpenProfile !== undefined;

  const handleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    if (targetId === null || onOpenProfile === undefined) return;
    event.stopPropagation();
    onOpenProfile({
      accountId: targetId,
      authorName,
      authorIsOperator,
      level: authorLevel ?? null,
      anchor: event.currentTarget,
    });
  };

  const identity = (
    <>
      {canOpen ? (
        <button type="button" className="comm-author-btn" onClick={handleOpen}>
          <span className="comm-author-text">{authorName}</span>
        </button>
      ) : (
        <span className="comm-author">{authorName}</span>
      )}
      <LevelBadge level={authorLevel ?? null} isOperator={authorIsOperator} />
      {authorIsOperator && <span className="comm-op-badge">운영</span>}
    </>
  );

  return (
    <>
      {showAvatar &&
        (canOpen ? (
          <button
            type="button"
            className={avatarButtonClassName}
            aria-label={`${authorName} 활동 기록 보기`}
            onClick={handleOpen}
          >
            <ChatAvatar
              accountId={targetId}
              isOperator={authorIsOperator}
              level={authorLevel ?? null}
              size="post"
              edge="surface"
            />
          </button>
        ) : (
          <ChatAvatar
            accountId={null}
            isOperator={authorIsOperator}
            level={null}
            size="post"
            edge="surface"
          />
        ))}
      {detail === undefined ? (
        identity
      ) : (
        <div className="comm-author-stack">
          <div className="comm-author-line">{identity}</div>
          {detail}
        </div>
      )}
    </>
  );
}
