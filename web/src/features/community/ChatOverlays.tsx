import { type RefObject, useEffect, useRef, useState } from "react";
import type { ChatAuthorSanctionItem, ChatMessageItem, SanctionDuration } from "../../api/community";
import { Popover } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { AuthorProfilePopover } from "./AuthorProfilePopover";
import { focusMessageTools, useChatSelfDeleteOpen } from "./chatDeleteWindow";
import type { ChatGroupItem } from "./chatModel";
import { SanctionFormPopover } from "./SanctionFormPopover";
import "./authorProfile.css";

export type ChatOverlayState =
  | { readonly kind: "none" }
  | {
      readonly kind: "profile";
      readonly group: ChatGroupItem;
      readonly anchor: HTMLElement;
    }
  | {
      readonly kind: "menu";
      readonly message: ChatMessageItem;
      readonly isOwn: boolean;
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
  readonly signedIn: boolean;
  readonly isOperator: boolean;
  readonly currentAccountId: string | null;
  readonly onChangeOverlay: (next: ChatOverlayState) => void;
  readonly onDeleteOwn: (message: ChatMessageItem) => Promise<void>;
  readonly onConfirmDelete: (message: ChatMessageItem) => Promise<void>;
  readonly onReport: (message: ChatMessageItem) => Promise<void>;
  readonly onBlock: (accountId: string, authorName: string) => Promise<void>;
  readonly onSanction: (params: {
    readonly message: ChatMessageItem | null;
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

function OwnMessageMenu({
  surface,
  message,
  isOperator,
  root,
  bubbleAnchor,
  onClose,
  onDelete,
}: {
  readonly surface: "desktop" | "phone";
  readonly message: ChatMessageItem;
  readonly isOperator: boolean;
  readonly root: RefObject<HTMLElement | null>;
  readonly bubbleAnchor: HTMLElement;
  readonly onClose: () => void;
  readonly onDelete: (message: ChatMessageItem) => Promise<void>;
}) {
  const open = useChatSelfDeleteOpen(message);
  const deletable = open || isOperator;

  useEffect(() => {
    if (deletable) return;
    if (document.activeElement === document.body) focusMessageTools(bubbleAnchor);
    onClose();
  }, [bubbleAnchor, deletable, onClose]);

  if (!deletable) return null;

  return (
    <Menu
      label="메시지 동작"
      items={[
        {
          kind: "action",
          label: "삭제",
          danger: true,
          onSelect: () => {
            void onDelete(message);
          },
        },
      ]}
      root={root}
      placement="bottom"
      className={surface === "phone" ? "ch-menu-phone" : undefined}
      onClose={onClose}
    />
  );
}

export function ChatOverlays({
  surface,
  overlay,
  signedIn,
  isOperator,
  currentAccountId,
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

  if (overlay.kind === "profile") {
    if (overlay.group.accountId === null) return null;
    const representativeMessage = overlay.group.messages[overlay.group.messages.length - 1]!;
    return (
      <AuthorProfilePopover
        target={{
          accountId: overlay.group.accountId,
          authorName: overlay.group.authorName,
          authorIsOperator: overlay.group.authorIsOperator,
          level: overlay.group.authorLevel,
          anchor: overlay.anchor,
        }}
        surface={surface}
        signedIn={signedIn}
        isOperator={isOperator}
        currentAccountId={currentAccountId}
        onClose={close}
        onReport={() => onReport(representativeMessage)}
        onBlock={onBlock}
        onSanction={({ accountId, authorName, duration, reason }) =>
          onSanction({
            message: null,
            accountId,
            authorName,
            duration,
            reason,
            deleteMessage: false,
          })
        }
        onLiftSanction={onLiftSanction}
      />
    );
  }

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
        accountId={overlay.accountId}
        authorName={overlay.authorName}
        anchor={overlay.anchor}
        showDeleteMessageOption
        onClose={close}
        onSubmit={(params) =>
          onSanction({
            message: overlay.message,
            ...params,
          })
        }
      />
    );
  }

  if (overlay.isOwn) {
    return (
      <OwnMessageMenu
        key={`menu-${overlay.message.id}`}
        surface={surface}
        message={overlay.message}
        isOperator={isOperator}
        root={menuAnchorRef}
        bubbleAnchor={overlay.bubbleAnchor}
        onClose={close}
        onDelete={onDeleteOwn}
      />
    );
  }

  const items: MenuItem[] = [];
  if (isOperator && !overlay.message.authorIsOperator) {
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
