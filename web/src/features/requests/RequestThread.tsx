import { type FormEvent, useEffect, useState } from "react";
import { formatCommunityTime } from "../../api/community";
import type { OpsRequestStatusAction, RequestDetailItem, RequestImageItem } from "../../api/requests";
import { Badge } from "../ui/Badge";
import { Notice } from "../ui/Notice";
import { formatScreenDiagnostics } from "./diagnostics";
import { ImageLightbox } from "./ImageLightbox";
import {
  opsRequestStatusBadge,
  REQUEST_BODY_MAX,
  requestKindLabel,
  userRequestStatusBadge,
} from "./requestView";

export interface RequestThreadProps {
  readonly detail: RequestDetailItem;
  readonly forOps: boolean;
  readonly withReply: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onSendReply?: (body: string) => Promise<boolean>;
  readonly onDelete?: () => Promise<void>;
  readonly onChangeStatus?: (action: OpsRequestStatusAction) => Promise<void>;
}

export function RequestThread({
  detail,
  forOps,
  withReply,
  busy = false,
  error = null,
  onSendReply,
  onDelete,
  onChangeStatus,
}: RequestThreadProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [lightboxImage, setLightboxImage] = useState<RequestImageItem | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setReplyText("");
    setLightboxImage(null);
  }, [detail.id]);

  const badge = forOps ? opsRequestStatusBadge(detail.status) : userRequestStatusBadge(detail.status);
  const sentTime = `${forOps ? `${detail.authorName} · ` : ""}${formatCommunityTime(detail.createdAtMs)} 보냄`;
  const replyPlaceholder = forOps ? "답변을 적어 주세요" : "더 적을 내용이 있으면 남겨 주세요";
  const replyButtonLabel = forOps ? "답변 보내기" : "보내기";

  const handleReplySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = replyText.trim();
    if (trimmed === "" || busy || !onSendReply) return;
    const ok = await onSendReply(trimmed);
    if (ok) setReplyText("");
  };

  return (
    <div className="rq-thread" data-request-detail={detail.id}>
      <div className="rq-head">
        <div>
          <h2 className="rq-title page-part-title">{requestKindLabel(detail.kind)}</h2>
          <div className="rq-head-meta num">
            <Badge tone={badge.tone}>{badge.label}</Badge>
            <span>{sentTime}</span>
          </div>
        </div>

        {!forOps && onDelete && (
          confirmDelete ? (
            <div className="rq-confirm">
              <span className="rq-wait">답변까지 지웁니다</span>
              <button
                type="button"
                className="btn-ghost"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                취소
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={busy}
                onClick={() => void onDelete()}
              >
                삭제
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            >
              삭제
            </button>
          )
        )}
      </div>

      <div className="rq-msgs">
        {detail.messages.map((msg, index) => (
          <div key={msg.id} className="rq-msg" data-from={msg.authorRole}>
            <div className="rq-msg-top">
              <span>{msg.authorRole === "ops" ? "tikk 운영" : forOps ? msg.authorName : "나"}</span>
              <time className="num">{formatCommunityTime(msg.createdAtMs)}</time>
            </div>
            <p>{msg.body}</p>
            {index === 0 && detail.images.length > 0 && (
              <div className="rq-msg-images">
                {detail.images.map((img, imgIndex) => (
                  <button
                    key={img.id}
                    type="button"
                    className="rq-msg-thumb"
                    aria-label={`첨부 그림 ${imgIndex + 1} 크게 보기`}
                    onClick={() => setLightboxImage(img)}
                  >
                    <img src={img.url} alt={`첨부 그림 ${imgIndex + 1}`} />
                  </button>
                ))}
              </div>
            )}
            {index === 0 && detail.screenContext !== null && (
              <p className="rq-screen num">{formatScreenDiagnostics(detail.screenContext)}</p>
            )}
          </div>
        ))}
      </div>

      {!forOps && detail.status === "waiting" && (
        <p className="rq-wait">답변을 기다리는 중입니다</p>
      )}

      {error !== null && <Notice tone="danger">{error}</Notice>}

      {withReply && onSendReply && (
        <form className="rq-field" onSubmit={(event) => void handleReplySubmit(event)}>
          <textarea
            className="ui-field rq-text"
            rows={3}
            maxLength={REQUEST_BODY_MAX}
            placeholder={replyPlaceholder}
            aria-label={replyPlaceholder}
            value={replyText}
            onChange={(event) => setReplyText(event.target.value)}
          />
          <div className="rq-actions">
            <span className="rq-hint" />
            {forOps && onChangeStatus && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void onChangeStatus(detail.status === "done" ? "reopen" : "done")}
              >
                {detail.status === "done" ? "다시 열기" : "완료로 바꾸기"}
              </button>
            )}
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || replyText.trim().length === 0}
            >
              {replyButtonLabel}
            </button>
          </div>
        </form>
      )}

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}
