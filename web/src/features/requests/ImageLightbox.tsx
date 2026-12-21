import { useEffect, useRef } from "react";
import type { RequestImageItem } from "../../api/requests";
import { CloseIcon } from "../../ui/icons";

export interface ImageLightboxProps {
  readonly image: RequestImageItem | null;
  readonly onClose: () => void;
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (image === null) return;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [image, onClose]);

  if (image === null) return null;

  return (
    <div
      className="rq-lightbox-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="첨부 그림 크게 보기"
        className="rq-lightbox"
      >
        <div className="rq-lightbox-head">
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
        <img src={image.url} alt="첨부 그림" className="rq-lightbox-img" />
      </div>
    </div>
  );
}
