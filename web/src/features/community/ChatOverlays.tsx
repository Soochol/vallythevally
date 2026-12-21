import { type FormEvent, useRef, useState } from "react";
import type { ChatAuthorSanctionItem, ChatMessageItem, SanctionDuration } from "../../api/community";
import { CheckIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";
import { PopoverFrame } from "../overlay/PopoverFrame";

const SANCTION_DURATIONS: readonly { readonly value: SanctionDuration; readonly label: string }[] = [
  { value: "1d", label: "1일" },
  { value: "7d", label: "7일" },
  { value: "permanent", label: "영구" },
];

const QUICK_REASONS = ["도배", "욕설", "광고", "투자 권유"] as const;

export type ChatOverlayState =
  | { readonly kind: "none" }
  | {
      readonly kind: "menu";
      readonly message: ChatMessageItem;
      readonly isOwn: boolean;
      readonly canSelfDelete: boolean;
      readonly activeSanction: ChatAuthorSanctionItem | null;
      readonly anchor: HTMLElement;
      readonly bubbleAnchor: HTMLElement;
    }
  | {
      readonly kind: "confirm_delete";
      readonly message: ChatMessageItem;
      readonly anchor: HTMLElement;
    }
  | {
      readonly kind: "sanction";
      readonly message: ChatMessageItem;
      readonly accountId: string;
      readonly authorName: string;
      readonly anchor: HTMLElement;
    };

export interface ChatOverlaysProps {
  readonly surface: "desktop" | "phone";
  readonly overlay: ChatOverlayState;
  readonly isOperator: boolean;
  readonly onChangeOverlay: (next: ChatOverlayState) => void;
  readonly onDeleteOwn: (message: ChatMessageItem) => Promise<void>;
  readonly onConfirmDelete: (message: ChatMessageItem) => Promise<void>;
  readonly onReport: (message: ChatMessageItem) => Promise<void>;
  readonly onBlock: (accountId: string, authorName: string) => Promise<void>;
  readonly onSanction: (params: {
    readonly message: ChatMessageItem;
    readonly accountId: string;
    readonly authorName: string;
    readonly duration: SanctionDuration;
    readonly reason: string;
    readonly deleteMessage: boolean;
  }) => Promise<void>;
  readonly onLiftSanction: (
    sanctionId: string,
    accountId: string,
    authorName: string,
  ) => Promise<void>;
}

function SanctionFormPopover({
  surface,
  message,
  accountId,
  authorName,
  anchor,
  onClose,
  onSubmit,
}: {
  readonly surface: "desktop" | "phone";
  readonly message: ChatMessageItem;
  readonly accountId: string;
  readonly authorName: string;
  readonly anchor: HTMLElement;
  readonly onClose: () => void;
  readonly onSubmit: ChatOverlaysProps["onSanction"];
}) {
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
        message,
        accountId,
        authorName,
        duration,
        reason: trimmed,
        deleteMessage,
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
          <button
            type="button"
            role="checkbox"
            aria-checked={deleteMessage}
            className="ch-pop-also"
            onClick={() => setDeleteMessage((prev) => !prev)}
          >
            <span className="ch-pop-check" data-checked={deleteMessage ? "true" : undefined} aria-hidden="true">
              {deleteMessage && <CheckIcon size={12} />}
            </span>
            <span>이 메시지도 모두에게서 삭제</span>
          </button>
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

function DeleteConfirmPopover({
  surface,
  message,
  anchor,
  onClose,
  onConfirm,
}: {
  readonly surface: "desktop" | "phone";
  readonly message: ChatMessageItem;
  readonly anchor: HTMLElement;
  readonly onClose: () => void;
  readonly onConfirm: (message: ChatMessageItem) => Promise<void>;
}) {
  const anchorRef = useRef<HTMLElement | null>(anchor);
  anchorRef.current = anchor;
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Popover
      anchor={anchorRef}
      placement="bottom"
      role="alertdialog"
      aria-label="메시지 삭제"
      className={surface === "phone" ? "ch-pop ch-pop-phone" : "ch-pop"}
      onClose={onClose}
    >
      <PopoverFrame>
        <div className="ch-pop-ask">
          <strong className="ch-pop-title">모두에게서 삭제할까요?</strong>
          <p className="ch-pop-desc">되돌릴 수 없습니다.</p>
          <div className="ch-pop-actions">
            <button type="button" className="btn btn-sm" onClick={onClose}>
              취소
            </button>
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={submitting}
              onClick={() => void handleConfirm()}
            >
              삭제
            </button>
          </div>
        </div>
      </PopoverFrame>
    </Popover>
  );
}

export function ChatOverlays({
  surface,
  overlay,
  isOperator,
  onChangeOverlay,
  onDeleteOwn,
  onConfirmDelete,
  onReport,
  onBlock,
  onSanction,
  onLiftSanction,
}: ChatOverlaysProps) {
  const menuAnchorRef = useRef<HTMLElement | null>(null);
  if (overlay.kind === "menu") {
    menuAnchorRef.current = overlay.anchor;
  }

  const close = () => onChangeOverlay({ kind: "none" });

  if (overlay.kind === "none") return null;

  if (overlay.kind === "confirm_delete") {
    return (
      <DeleteConfirmPopover
        key={`delete-${overlay.message.id}`}
        surface={surface}
        message={overlay.message}
        anchor={overlay.anchor}
        onClose={close}
        onConfirm={onConfirmDelete}
      />
    );
  }

  if (overlay.kind === "sanction") {
    return (
      <SanctionFormPopover
        key={`sanction-${overlay.message.id}`}
        surface={surface}
        message={overlay.message}
        accountId={overlay.accountId}
        authorName={overlay.authorName}
        anchor={overlay.anchor}
        onClose={close}
        onSubmit={onSanction}
      />
    );
  }

  const items: MenuItem[] = [];
  if (overlay.isOwn) {
    if (overlay.canSelfDelete || isOperator) {
      items.push({
        kind: "action",
        label: "삭제",
        danger: true,
        onSelect: () => {
          void onDeleteOwn(overlay.message);
        },
      });
    }
  } else if (isOperator && !overlay.message.authorIsOperator) {
    items.push({
      kind: "action",
      label: "메시지 삭제",
      danger: true,
      keepOpen: true,
      onSelect: () => {
        onChangeOverlay({
          kind: "confirm_delete",
          message: overlay.message,
          anchor: overlay.bubbleAnchor,
        });
      },
    });
    if (overlay.message.accountId !== null) {
      const targetAccountId = overlay.message.accountId;
      if (overlay.activeSanction !== null) {
        const sanctionId = overlay.activeSanction.id;
        items.push({
          kind: "action",
          label: "제한 풀기",
          onSelect: () => {
            void onLiftSanction(sanctionId, targetAccountId, overlay.message.authorName);
          },
        });
      } else {
        items.push({
          kind: "action",
          label: "활동 제한",
          danger: true,
          keepOpen: true,
          onSelect: () => {
            onChangeOverlay({
              kind: "sanction",
              message: overlay.message,
              accountId: targetAccountId,
              authorName: overlay.message.authorName,
              anchor: overlay.bubbleAnchor,
            });
          },
        });
      }
    }
  } else if (!overlay.message.authorIsOperator) {
    items.push({
      kind: "action",
      label: "신고하기",
      onSelect: () => {
        void onReport(overlay.message);
      },
    });
    if (overlay.message.accountId !== null) {
      const targetAccountId = overlay.message.accountId;
      items.push({
        kind: "action",
        label: "차단하기",
        danger: true,
        onSelect: () => {
          void onBlock(targetAccountId, overlay.message.authorName);
        },
      });
    }
  }

  if (items.length === 0) return null;

  return (
    <Menu
      key={`menu-${overlay.message.id}`}
      label="메시지 동작"
      items={items}
      root={menuAnchorRef}
      placement="bottom"
      className={surface === "phone" ? "ch-menu-phone" : undefined}
      onClose={() => close()}
    />
  );
}
