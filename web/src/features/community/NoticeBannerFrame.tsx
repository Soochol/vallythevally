import type { ReactNode, Ref } from "react";
import type { BroadcastItem } from "../../api/community";
import { CloseIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import "./community.css";

interface NoticeBannerFrameProps {
  readonly notice: BroadcastItem;
  readonly dismissing: boolean;
  readonly expanded?: boolean;
  readonly bodyId?: string;
  readonly bodyRef?: Ref<HTMLSpanElement>;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  onDismiss(): void;
}

export function NoticeBannerFrame({ notice, dismissing, expanded = false, bodyId, bodyRef, action, children, onDismiss }: NoticeBannerFrameProps) {
  return (
    <div className="comm-notice-banner" role="region" aria-label="중요 공지" data-testid="important-notice-banner" data-expanded={expanded ? "" : undefined}>
      <Badge tone="warning" size="sm">중요 공지</Badge>
      <div className="comm-notice-banner-text">
        <strong className="comm-notice-banner-title">{notice.title}</strong>
        {notice.body && <span ref={bodyRef} id={bodyId} className="comm-notice-banner-body">{notice.body}</span>}
        {children}
      </div>
      <div className="comm-notice-banner-actions">
        {action}
        <button type="button" className="icon-btn" aria-label="중요 공지 닫기" disabled={dismissing} onClick={onDismiss}>
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
