import { type ReactNode, useLayoutEffect, useRef } from "react";
import { trapTab } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { mountLayer } from "../../ui/topLayer";

export interface PhoneBottomSheetProps {
  readonly open: boolean;
  readonly ariaLabel: string;
  readonly title?: string;
  readonly testId?: string;
  readonly className?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function PhoneBottomSheetDialog({
  ariaLabel,
  title,
  testId,
  className,
  onClose,
  children,
}: Omit<PhoneBottomSheetProps, "open">) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    const active = document.activeElement;
    const previous = active instanceof HTMLElement && active !== document.body ? active : null;
    const unmount = mountLayer(backdrop, {
      backdrop: true,
      focus: false,
      focusTarget: previous,
      onClose: () => onCloseRef.current(),
    });
    sheetRef.current?.focus();
    return unmount;
  }, []);

  return (
    <div
      ref={backdropRef}
      className="phone-menu-scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-testid={testId}
        tabIndex={-1}
        className={className ? `phone-menu-sheet ${className}` : "phone-menu-sheet"}
        onKeyDown={trapTab}
      >
        <button
          type="button"
          className="phone-menu-handle-btn"
          aria-label={`${ariaLabel} 닫기`}
          onClick={onClose}
        >
          <span className="phone-menu-handle-pill" aria-hidden="true" />
        </button>

        {title && (
          <div className="phone-sheet-top">
            <h2 className="phone-sheet-title">{title}</h2>
            <button
              type="button"
              className="phone-shell-icon-btn"
              aria-label="닫기"
              onClick={onClose}
            >
              <CloseIcon size={18} />
            </button>
          </div>
        )}

        <div className="phone-menu-body">{children}</div>
      </div>
    </div>
  );
}

export function PhoneBottomSheet({ open, ...rest }: PhoneBottomSheetProps) {
  if (!open) return null;
  return <PhoneBottomSheetDialog {...rest} />;
}
