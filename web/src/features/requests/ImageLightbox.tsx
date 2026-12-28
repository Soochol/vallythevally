import { useEffect, useId, useRef } from "react";
import type { RequestImageItem } from "../../api/requests";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import "./image-lightbox.css";

export interface ImageLightboxProps {
  readonly image: RequestImageItem | null;
  readonly onClose: () => void;
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (image === null) return;
    closeRef.current?.focus();
  }, [image]);

  if (image === null) return null;

  return (
    <DialogFrame
      labelledBy={titleId}
      width="w-auto max-w-[min(92vw,960px)]"
      size="compact"
      plain
      onClose={onClose}
      panelClassName="rq-lightbox"
    >
      <div className="rq-lightbox-head">
        <h2 id={titleId} className="sr-only">첨부 그림 크게 보기</h2>
        <button
          ref={closeRef}
          type="button"
          className="icon-btn rq-lightbox-close"
          aria-label="닫기"
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="rq-lightbox-body">
        <img src={image.url} alt="첨부 그림" className="rq-lightbox-img" />
      </div>
    </DialogFrame>
  );
}
