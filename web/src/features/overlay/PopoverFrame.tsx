import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { CheckIcon, CloseIcon, SearchIcon } from "../../ui/icons";
import { Switch } from "../ui/Switch";

type PopoverHead =
  | { readonly title: ReactNode; readonly aside?: ReactNode; readonly onClose?: () => void; readonly closeLabel?: string; readonly closeTestId?: string }
  | { readonly search: ReactNode };

interface PopoverFrameProps {
  readonly head?: PopoverHead;
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly children?: ReactNode;
}

export function PopoverFrame({ head, footer, className = "", children }: PopoverFrameProps) {
  return (
    <div className={className ? `pop-frame ${className}` : "pop-frame"}>
      {head !== undefined && ("search" in head ? (
        <div className="pop-frame-search">{head.search}</div>
      ) : (
        <div className="pop-frame-head">
          <div className="pop-frame-title">{head.title}</div>
          {head.aside !== undefined && <div className="pop-frame-aside">{head.aside}</div>}
          {head.onClose !== undefined && (
            <button type="button" className="pop-frame-close" aria-label={head.closeLabel ?? "닫기"} data-testid={head.closeTestId} onClick={head.onClose}>
              <CloseIcon size={12} />
            </button>
          )}
        </div>
      ))}
      <div className="pop-frame-body">{children}</div>
      {footer !== undefined && <div className="pop-frame-foot">{footer}</div>}
    </div>
  );
}

interface PopSearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className"> {
  readonly ref?: Ref<HTMLInputElement>;
  readonly trailing?: ReactNode;
}

export function PopSearchField({ ref, trailing, ...rest }: PopSearchFieldProps) {
  return (
    <label className="pop-search">
      <SearchIcon size={14} />
      <input {...rest} ref={ref} type="text" className="pop-search-input" />
      {trailing}
    </label>
  );
}

interface PopGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "role" | "aria-labelledby"> {
  readonly label: ReactNode;
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}

export function PopGroup({ label, aside, className = "", children, ...rest }: PopGroupProps) {
  const labelId = useId();
  const heading = <div id={labelId} className="pop-group-label">{label}</div>;
  return (
    <div {...rest} role="group" aria-labelledby={labelId} className={className ? `pop-group ${className}` : "pop-group"}>
      {aside === undefined ? heading : (
        <div className="pop-group-head">
          {heading}
          <div className="pop-row-control">{aside}</div>
        </div>
      )}
      {children}
    </div>
  );
}

interface PopRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}

export function PopRow({ label, description, className = "", children, ...rest }: PopRowProps) {
  return (
    <div {...rest} className={className ? `pop-row ${className}` : "pop-row"}>
      <div className="pop-row-text">
        <span className="pop-row-label">{label}</span>
        {description !== undefined && <span className="pop-row-desc">{description}</span>}
      </div>
      {children !== undefined && <div className="pop-row-control">{children}</div>}
    </div>
  );
}

interface PopSwitchRowProps {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly testId?: string;
  readonly beforeSwitch?: ReactNode;
}

export function PopSwitchRow({ label, description, checked, onChange, ariaLabel, disabled = false, title, testId, beforeSwitch }: PopSwitchRowProps) {
  const switchId = useId();
  const descriptionId = useId();
  return (
    <div className="pop-row" title={title}>
      <div className="pop-row-text">
        <label htmlFor={switchId} className="pop-row-label">{label}</label>
        {description !== undefined && <span id={descriptionId} className="pop-row-desc">{description}</span>}
      </div>
      <div className="pop-row-control">
        {beforeSwitch}
        <Switch
          id={switchId}
          size="sm"
          checked={checked}
          disabled={disabled}
          ariaLabel={ariaLabel}
          ariaDescribedBy={description !== undefined ? descriptionId : undefined}
          testId={testId}
          onChange={onChange}
        />
      </div>
    </div>
  );
}

interface PopToggleProps {
  readonly label: string;
  readonly ariaLabel?: string;
  readonly meta?: ReactNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onPeek?: (checked: boolean | null) => void;
  readonly onChange: (checked: boolean) => void;
}

export function PopToggle({ label, ariaLabel, meta, checked, disabled = false, title, onPeek, onChange }: PopToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      title={title}
      className="pop-toggle"
      onPointerEnter={onPeek && ((event) => { if (event.pointerType !== "touch") onPeek(!checked); })}
      onPointerLeave={onPeek && (() => onPeek(null))}
      onClick={() => {
        onPeek?.(null);
        onChange(!checked);
      }}
    >
      <CheckIcon size={12} />
      <span className="pop-toggle-label">{label}</span>
      {meta !== undefined && <span className="pop-toggle-meta">{meta}</span>}
    </button>
  );
}

export function PopToggles({ children }: { readonly children: ReactNode }) {
  return <div className="pop-toggles">{children}</div>;
}

type PopItemRole = "menuitemradio" | "radio" | "option" | "menuitem";

interface PopItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "aria-checked" | "aria-selected"> {
  readonly selected?: boolean;
  readonly role?: PopItemRole;
  readonly lead?: ReactNode;
  readonly meta?: ReactNode;
  readonly ref?: Ref<HTMLButtonElement>;
}

export function PopItem({ selected = false, role = "menuitemradio", lead, meta, className = "", children, ...rest }: PopItemProps) {
  const choice = role === "menuitemradio" || role === "radio";
  return (
    <button
      {...rest}
      type="button"
      role={role}
      aria-checked={choice ? selected : undefined}
      aria-selected={role === "option" ? selected : undefined}
      data-selected={selected ? "" : undefined}
      className={className ? `pop-item ${className}` : "pop-item"}
    >
      {lead !== undefined && <span className="pop-item-lead" aria-hidden="true">{lead}</span>}
      <span className="pop-item-label">{children}</span>
      {meta !== undefined && <span className="pop-item-meta">{meta}</span>}
    </button>
  );
}
