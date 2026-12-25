import { type FormEvent, useEffect, useState } from "react";
import { formatCommunityTime } from "../../api/community";
import type { OpsRequestStatusAction, RequestDetailItem, RequestImageItem } from "../../api/requests";
import { ChatAvatar } from "../community/ChatAvatar";
import { Notice } from "../ui/Notice";
import { formatScreenDiagnostics } from "./diagnostics";
import { ImageLightbox } from "./ImageLightbox";
import {
  opsRequestStatusBadge,
  REQUEST_BODY_MAX,
  requestKindLabel,
  requestTitle,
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

  const status = forOps ? opsRequestStatusBadge(detail.status) : userRequestStatusBadge(detail.status);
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
          <h2 className="rq-title page-part-title">{requestTitle(detail)}</h2>
          <p className="rq-head-meta num">
            <span>{requestKindLabel(detail.kind)}</span>
            <span className="rq-status" data-tone={status.tone}>
              {status.label}
            </span>
            {forOps && <span>{detail.authorName}</span>}
            {detail.screenContext !== null && (
              <span className="rq-screen">{formatScreenDiagnostics(detail.screenContext)}</span>
            )}
          </p>
        </div>

        {onChangeStatus && (
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void onChangeStatus(detail.status === "done" ? "reopen" : "done")}
          >
            {detail.status === "done" ? "다시 열기" : "완료로 바꾸기"}
          </button>
        )}

        {!forOps && onDelete && (
          confirmDelete ? (
            <div className="rq-confirm">
              <span className="rq-wait">답변까지 지웁니다</span>
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                취소
              </button>
              <button
                type="button"
                className="btn-danger btn-sm"
                disabled={busy}
                onClick={() => void onDelete()}
              >
                삭제
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
            >
              삭제
            </button>
          )
        )}
      </div>

      <div className="rq-msgs">
        {detail.messages.map((msg, index) => {
          const mine = (msg.authorRole === "ops") === forOps;
          const sentAt = <time className="rq-msg-time num">{formatCommunityTime(msg.createdAtMs)}</time>;
          return (
            <div key={msg.id} className="rq-msg" data-from={msg.authorRole} data-mine={mine ? "true" : undefined}>
              {msg.authorRole === "ops" && !mine && <ChatAvatar accountId={null} isOperator size="sm" edge="bg" />}
              <div className="rq-msg-col">
                {mine ? (
                  <span className="sr-only">나</span>
                ) : (
                  <div className="rq-msg-top">
                    <span className="rq-msg-name">{msg.authorRole === "ops" ? "리트레이딩 운영" : msg.authorName}</span>
                    {sentAt}
                  </div>
                )}
                <div className="rq-msg-line">
                  <div className="rq-bubble">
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
                  </div>
                  {mine && sentAt}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {!forOps && detail.status === "waiting" && (
        <p className="rq-wait">답변을 기다리는 중입니다</p>
      )}

      {error !== null && <Notice tone="danger">{error}</Notice>}

      {withReply && onSendReply && (
        <form className="rq-reply" onSubmit={(event) => void handleReplySubmit(event)}>
          <textarea
            className="rq-reply-input"
            rows={1}
            maxLength={REQUEST_BODY_MAX}
            placeholder={replyPlaceholder}
            aria-label={replyPlaceholder}
            value={replyText}
            onChange={(event) => setReplyText(event.target.value)}
          />
          <button type="submit" className="btn-primary" disabled={busy || replyText.trim().length === 0}>
            {replyButtonLabel}
          </button>
        </form>
      )}

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}
