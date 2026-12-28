import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { SlidingPlate } from "../overlay/PagePlate";
import { rovingTarget } from "./roving";

export type SegmentedTone = "up" | "down";

export type SegmentedLayout = "inline" | "grid";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  detail?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  title?: string;
  tone?: SegmentedTone;
  testId?: string;
}

interface Props<T extends string> {
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T | null;
  onChange(value: T): void;
  onPeek?(value: T | null): void;
  mode?: "radio" | "pressed";
  size?: "xs" | "sm" | "md";
  variant?: "default" | "boxed" | "plain" | "bare";
  layout?: SegmentedLayout;
  disabled?: boolean;
  arrowKeys?: boolean | "horizontal";
  className?: string;
  describedBy?: string;
  trailing?: ReactNode;
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  onPeek,
  mode = "radio",
  size = "md",
  variant = "default",
  layout = "inline",
  disabled = false,
  arrowKeys = true,
  className = "",
  describedBy,
  trailing,
}: Props<T>) {
  const group = useRef<HTMLDivElement>(null);
  const radio = mode === "radio";
  const isDisabled = (option: SegmentedOption<T>) => disabled || option.disabled === true;
  const selectedIndex = options.findIndex((option) => option.value === value && !isDisabled(option));
  const entryIndex = selectedIndex >= 0 ? selectedIndex : options.findIndex((option) => !isDisabled(option));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!arrowKeys || event.nativeEvent.isComposing) return;
    if (arrowKeys === "horizontal" && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const items = group.current?.querySelectorAll<HTMLElement>(":scope > .ui-seg-item");
    const current = options.findIndex((_, index) => items?.[index] === document.activeElement);
    const target = rovingTarget(options.map(isDisabled), current, event.key);
    if (target === null) return;
    event.preventDefault();
    items?.[target]?.focus();
    onChange(options[target]!.value);
  };

  return (
    <div
      ref={group}
      role={radio ? "radiogroup" : "group"}
      aria-label={label}
      aria-describedby={describedBy}
      data-size={size}
      data-variant={variant === "default" ? undefined : variant}
      data-layout={layout === "grid" ? "grid" : undefined}
      className={className ? `ui-seg ${className}` : "ui-seg"}
      onKeyDown={onKeyDown}
      onPointerLeave={onPeek && (() => onPeek(null))}
    >
      <SlidingPlate />
      {options.map((option, index) => {
        const chosen = option.value === value;
        const itemDisabled = isDisabled(option);
        return (
          <button
            key={option.value}
            type="button"
            role={radio ? "radio" : undefined}
            aria-label={option.ariaLabel}
            aria-checked={radio ? chosen : undefined}
            aria-pressed={radio ? undefined : chosen}
            tabIndex={radio && index !== entryIndex ? -1 : undefined}
            disabled={itemDisabled}
            title={option.title}
            data-tone={option.tone}
            data-testid={option.testId}
            className="ui-seg-item"
            onPointerEnter={onPeek && ((event) => { if (event.pointerType !== "touch") onPeek(chosen || itemDisabled ? null : option.value); })}
            onClick={() => {
              onPeek?.(null);
              onChange(option.value);
            }}
          >
            {option.detail !== undefined ? (
              <>
                <span className="ui-seg-label">{option.label}</span>
                <span className="ui-seg-sub">{option.detail}</span>
              </>
            ) : (
              option.label
            )}
          </button>
        );
      })}
      {trailing}
    </div>
  );
}
