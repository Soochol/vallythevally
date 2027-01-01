import { type ChangeEvent, type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ApiRequestError } from "../../api/http";
import {
  createRequest,
  type RequestDetailItem,
  type RequestImageItem,
  type RequestKind,
  uploadRequestImage,
} from "../../api/requests";
import { CloseIcon, ImageIcon } from "../../ui/icons";
import { Notice } from "../ui/Notice";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { TextLimitCount } from "../ui/TextLimitCount";
import { composeKindOf } from "./composeState";
import {
  collectScreenDiagnostics,
  formatScreenDiagnostics,
  getPreviousScreenLabel,
  readWebAppVersion,
  resolveClientAppVersion,
} from "./diagnostics";
import {
  REQUEST_BODY_MAX,
  REQUEST_KINDS,
  REQUEST_MAX_IMAGES,
  requestKindPlaceholder,
} from "./requestView";

const KIND_OPTIONS = REQUEST_KINDS.map(({ id, label }) => ({ value: id, label }));

export interface RequestComposerProps {
  readonly onCreated: (detail: RequestDetailItem) => void;
  readonly textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function RequestComposer({ onCreated, textareaRef }: RequestComposerProps) {
  const location = useLocation();
  const askedKind = composeKindOf(location.state);
  const [kind, setKind] = useState<RequestKind>(askedKind ?? "feature");
  const [body, setBody] = useState("");
  const [images, setImages] = useState<readonly RequestImageItem[]>([]);
  const [includeScreen, setIncludeScreen] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>(() => readWebAppVersion());
  const [, setResizeTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (askedKind !== null) setKind(askedKind);
  }, [askedKind, location.key]);

  useEffect(() => {
    let cancelled = false;
    void resolveClientAppVersion().then((resolved) => {
      if (!cancelled) setAppVersion(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (kind !== "bug") return;
    const onResize = () => setResizeTick((tick) => tick + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [kind]);

  const screenContext = kind === "bug" ? collectScreenDiagnostics(getPreviousScreenLabel(), appVersion) : null;

  const handleImagePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    const remaining = REQUEST_MAX_IMAGES - images.length;
    if (remaining <= 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await Promise.all(files.slice(0, remaining).map((file) => uploadRequestImage(file)));
      setImages((prev) => [...prev, ...uploaded]);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "그림을 올리지 못했습니다");
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (trimmed === "" || uploading || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createRequest({
        kind,
        body: trimmed,
        ...(images.length > 0 ? { imageIds: images.map((img) => img.id) } : {}),
        ...(screenContext !== null && includeScreen ? { screenContext } : {}),
      });
      setBody("");
      setImages([]);
      setUploadError(null);
      onCreated(created);
    } catch (error) {
      setSubmitError(error instanceof ApiRequestError ? error.message : "요청을 보내지 못했습니다");
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = body.trim().length > 0 && !uploading && !submitting;

  return (
    <form className="rq-form" onSubmit={(event) => void handleSubmit(event)}>
      <div>
        <div className="rq-form-top">
          <h2 className="rq-title page-part-title">새 요청</h2>
          <Segmented
            label="종류"
            variant="bare"
            size="sm"
            options={KIND_OPTIONS}
            value={kind}
            onChange={(next) => {
              setKind(next);
              if (submitError !== null) setSubmitError(null);
            }}
          />
        </div>
        <p className="rq-lead">보낸 내용은 운영자만 봅니다. 답변이 오면 알림으로 알려 드립니다. 종목·매매 상담에는 답하지 않습니다.</p>
      </div>

      <div className="rq-box">
        <textarea
          ref={textareaRef}
          className="rq-text"
          rows={8}
          maxLength={REQUEST_BODY_MAX}
          placeholder={requestKindPlaceholder(kind)}
          aria-label="내용"
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            if (submitError !== null) setSubmitError(null);
          }}
        />

        {images.length > 0 && (
          <div className="rq-thumbs">
            {images.map((img, index) => (
              <div key={img.id} className="rq-thumb">
                <img src={img.url} alt={`첨부 그림 ${index + 1}`} className="rq-thumb-img" />
                <button
                  type="button"
                  className="icon-btn rq-thumb-remove"
                  aria-label={`첨부 그림 ${index + 1} 빼기`}
                  onClick={() => setImages((prev) => prev.filter((item) => item.id !== img.id))}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="rq-box-foot">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="sr-only"
            aria-label="그림 파일 고르기"
            onChange={(event) => void handleImagePick(event)}
          />
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={uploading || images.length >= REQUEST_MAX_IMAGES}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImageIcon size={14} />
            <span>{uploading ? "올리는 중" : "그림 추가"}</span>
          </button>
          {images.length > 0 && (
            <span className="rq-pics-count num">
              {images.length}/{REQUEST_MAX_IMAGES}
            </span>
          )}
          <span className="rq-hint" />
          <TextLimitCount length={body.length} max={REQUEST_BODY_MAX} />
        </div>
      </div>

      {uploadError !== null && <Notice tone="danger">{uploadError}</Notice>}

      {screenContext !== null && (
        <Switch
          checked={includeScreen}
          onChange={setIncludeScreen}
          testId="request-screen-context"
          label={
            <span className="rq-info">
              <span>보던 화면 정보 함께 보내기</span>
              <span className="num">{formatScreenDiagnostics(screenContext)}</span>
            </span>
          }
        />
      )}

      {submitError !== null && <Notice tone="danger">{submitError}</Notice>}

      <div className="rq-actions">
        <p className="rq-hint">계좌번호, 비밀번호, 앱 키는 적지 마세요.</p>
        <button type="submit" className="btn-primary" disabled={!canSubmit}>
          {submitting ? "보내는 중" : "보내기"}
        </button>
      </div>
    </form>
  );
}
