import { type FormEvent, useRef, useState } from "react";
import type { SanctionDuration } from "../../api/community";
import { CheckIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import "./authorProfile.css";

const SANCTION_DURATIONS: readonly { readonly value: SanctionDuration; readonly label: string }[] = [
  { value: "1d", label: "1일" },
  { value: "7d", label: "7일" },
  { value: "permanent", label: "영구" },
];

const QUICK_REASONS = ["도배", "욕설", "광고", "투자 권유"] as const;

export interface SanctionFormPopoverProps {
  readonly surface: "desktop" | "phone";
  readonly accountId: string;
  readonly authorName: string;
  readonly anchor: HTMLElement;
  readonly showDeleteMessageOption?: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (params: {
    readonly accountId: string;
    readonly authorName: string;
    readonly duration: SanctionDuration;
    readonly reason: string;
    readonly deleteMessage: boolean;
  }) => Promise<void>;
}

export function SanctionFormPopover({
  surface,
  accountId,
  authorName,
  anchor,
  showDeleteMessageOption = false,
  onClose,
  onSubmit,
}: SanctionFormPopoverProps) {
  const anchorRef = useRef<HTMLElement | null>(anchor);
  anchorRef.current = anchor;
  const [duration, setDuration] = useState<SanctionDuration>("1d");
  const [reason, setReason] = useState("");
  const [deleteMessage, setDeleteMessage] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const trimmed = reason.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit({
        accountId,
        authorName,
        duration,
        reason: trimmed,
        deleteMessage: showDeleteMessageOption && deleteMessage,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Popover
      anchor={anchorRef}
      placement="bottom"
      role="dialog"
      aria-label={`${authorName} 활동 제한`}
      className={surface === "phone" ? "ch-pop ch-pop-phone" : "ch-pop"}
      onClose={onClose}
    >
      <PopoverFrame>
        <form className="ch-pop-limit" onSubmit={(e) => void handleSubmit(e)}>
          <strong className="ch-pop-title">{authorName} 님 활동 제한</strong>
          <p className="ch-pop-desc">채팅, 글, 댓글을 쓸 수 없게 됩니다.</p>
          <div className="ch-pop-spans" role="group" aria-label="제한 기간">
            {SANCTION_DURATIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className="ch-pop-span-btn"
                aria-pressed={duration === option.value}
                onClick={() => setDuration(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="ch-pop-quick">
            {QUICK_REASONS.map((preset) => (
              <button
                key={preset}
                type="button"
                className="ui-chip"
                onClick={() => setReason(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="ui-field ch-pop-reason"
            aria-label="사유"
            placeholder="사유 (상대에게 보입니다)"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {showDeleteMessageOption && (
            <button
              type="button"
              role="checkbox"
              aria-checked={deleteMessage}
              className="ch-pop-also"
              onClick={() => setDeleteMessage((prev) => !prev)}
            >
              <span
                className="ch-pop-check"
                data-checked={deleteMessage ? "true" : undefined}
                aria-hidden="true"
              >
                {deleteMessage && <CheckIcon size={12} />}
              </span>
              <span>이 메시지도 모두에게서 삭제</span>
            </button>
          )}
          <div className="ch-pop-actions">
            <button type="button" className="btn btn-sm" onClick={onClose}>
              취소
            </button>
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={!reason.trim() || submitting}
            >
              제한하기
            </button>
          </div>
        </form>
      </PopoverFrame>
    </Popover>
  );
}
