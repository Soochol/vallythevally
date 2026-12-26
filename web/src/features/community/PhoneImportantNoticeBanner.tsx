import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { BroadcastItem } from "../../api/community";
import { NoticeBannerFrame } from "./NoticeBannerFrame";
import { useImportantNotice } from "./useImportantNotice";

function useCutWhileFolded(body: RefObject<HTMLElement | null>, expanded: boolean): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (node === null || expanded) return;
    const measure = () => {
      if (node.clientWidth > 0) setCut(node.scrollWidth > node.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [body, expanded]);
  return cut;
}

interface PhoneNoticeProps {
  readonly notice: BroadcastItem;
  readonly dismissing: boolean;
  onDismiss(): void;
}

function PhoneNotice({ notice, dismissing, onDismiss }: PhoneNoticeProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const body = useRef<HTMLSpanElement>(null);
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const cut = useCutWhileFolded(body, expanded);
  const hasLineBreak = notice.body.trim().includes("\n");
  const noticePath = notice.noticePostId ? `/board/${encodeURIComponent(notice.noticePostId)}` : null;
  const linkPath = noticePath === pathname ? null : noticePath;
  const hasMore = cut || hasLineBreak || linkPath !== null;

  return (
    <NoticeBannerFrame
      notice={notice}
      dismissing={dismissing}
      onDismiss={onDismiss}
      expanded={expanded}
      bodyId={bodyId}
      bodyRef={body}
      action={
        hasMore && (
          <button type="button" className="btn-ghost btn-sm" aria-expanded={expanded} aria-controls={notice.body ? bodyId : undefined} onClick={() => setExpanded(!expanded)}>
            {expanded ? "접기" : "펼치기"}
          </button>
        )
      }
    >
      {expanded && linkPath !== null && (
        <button
          type="button"
          className="btn-ghost btn-sm comm-notice-banner-link"
          onClick={() => {
            setExpanded(false);
            void navigate(linkPath);
          }}
        >
          공지 글 보기
        </button>
      )}
    </NoticeBannerFrame>
  );
}

export function PhoneImportantNoticeBanner() {
  const { notice, dismissing, dismiss } = useImportantNotice();
  return notice === null ? null : <PhoneNotice key={notice.id} notice={notice} dismissing={dismissing} onDismiss={dismiss} />;
}
