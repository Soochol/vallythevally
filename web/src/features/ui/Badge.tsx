import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "up" | "down";
export type BadgeSize = "xs" | "sm";

export function Badge({
  tone = "neutral",
  size,
  dot = false,
  children,
  className = "",
}: {
  tone?: BadgeTone;
  size?: BadgeSize;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span data-tone={tone} data-size={size} className={className ? `ui-badge ${className}` : "ui-badge"}>
      {dot && <span aria-hidden="true" className="ui-badge-dot" />}
      {children}
    </span>
  );
}
