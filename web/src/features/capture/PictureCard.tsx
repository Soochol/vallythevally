import { useLayoutEffect, useRef } from "react";
import { CloseIcon, PenIcon } from "../../ui/icons";
import type { Box } from "./box";
import type { ChatPicture } from "./chatPicture";
import { landPicture } from "./landPicture";
import { PictureCanvas } from "./PictureCanvas";

const THUMB = { width: 124, height: 80 } as const;

export interface PictureCardProps {
  readonly picture: ChatPicture;
  readonly from: Box | null;
  readonly busy: boolean;
  readonly onChange: (picture: ChatPicture) => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}

export function PictureCard({ picture, from, busy, onChange, onEdit, onRemove }: PictureCardProps) {
  const thumbRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    if (thumbRef.current !== null) return landPicture(thumbRef.current, from);
  }, [from]);

  return (
    <div className="cap-card" data-testid="chat-picture">
      <button type="button" className="cap-thumb" aria-label="그림 다듬기" title="다듬기" disabled={busy} onClick={onEdit}>
        <PictureCanvas ref={thumbRef} picture={picture} maxWidth={THUMB.width} maxHeight={THUMB.height} maxScale={2} />
      </button>
      <div className="cap-info">
        <div className="cap-info-head">
          <b>{picture.name}</b>
          <button type="button" className="ch-ico" aria-label="다듬기" title="다듬기" disabled={busy} onClick={onEdit}>
            <PenIcon size={15} />
          </button>
          <button type="button" className="ch-ico" aria-label="그림 빼기" title="빼기" disabled={busy} onClick={onRemove}>
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="cap-chips">
          {picture.symbolToken !== null && (
            <button type="button" className="cap-chip" aria-pressed={picture.tagsSymbol} title="그림 아래에 종목을 붙입니다" disabled={busy} onClick={() => onChange({ ...picture, tagsSymbol: !picture.tagsSymbol })}>
              {picture.symbolToken}
            </button>
          )}
          {picture.open !== null && (
            <button type="button" className="cap-chip" aria-pressed={picture.hidesAmounts} title="수량과 금액을 가립니다" disabled={busy} onClick={() => onChange({ ...picture, hidesAmounts: !picture.hidesAmounts })}>
              금액 가림
            </button>
          )}
          {busy ? (
            <span className="cap-note" role="status">보내는 중</span>
          ) : (
            picture.checkAccount && <span className="cap-note">계좌가 보이면 다듬기에서 가리세요</span>
          )}
        </div>
      </div>
    </div>
  );
}
