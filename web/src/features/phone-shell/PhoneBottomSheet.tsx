import { type ReactNode, useEffect, useRef } from "react";
import { CloseIcon } from "../../ui/icons";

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
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const active = document.activeElement;
    const previous = active instanceof HTMLElement && active !== document.body ? active : null;
    sheetRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (previous?.isConnected) {
        previous.focus();
      }
    };
  }, []);

  return (
    <>
      <div
        className="phone-menu-scrim"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-testid={testId}
        tabIndex={-1}
        className={className ? `phone-menu-sheet ${className}` : "phone-menu-sheet"}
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
    </>
  );
}

export function PhoneBottomSheet({ open, ...rest }: PhoneBottomSheetProps) {
  if (!open) return null;
  return <PhoneBottomSheetDialog {...rest} />;
}
