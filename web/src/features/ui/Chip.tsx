import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { BadgeTone } from "./Badge";

export type ChipSize = "xs" | "sm";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "aria-pressed"> {
  pressed: boolean;
  onPressedChange(next: boolean): void;
  size?: ChipSize;
  tone?: BadgeTone;
  children: ReactNode;
}

export function Chip({ pressed, onPressedChange, size, tone, children, className = "", onClick, ...rest }: Props) {
  return (
    <button
      type="button"
      {...rest}
      data-size={size}
      data-tone={tone}
      aria-pressed={pressed}
      className={className ? `ui-chip ${className}` : "ui-chip"}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onPressedChange(!pressed);
      }}
    >
      {children}
    </button>
  );
}
