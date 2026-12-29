import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";

type FigureTone = "up" | "down";

type TextButtonTone = "cancel" | "danger";

interface WindowToolbarProps extends HTMLAttributes<HTMLDivElement> {
  trailing?: ReactNode;
  buttons?: boolean;
}

export function WindowToolbar({ trailing, buttons = false, className = "", children, ...rest }: WindowToolbarProps) {
  return (
    <div {...rest} data-buttons={buttons ? "" : undefined} className={className ? `win-toolbar ${className}` : "win-toolbar"}>
      {children}
      {trailing !== undefined && trailing !== null && <div className="win-toolbar-trailing">{trailing}</div>}
    </div>
  );
}

interface WindowSummaryProps extends HTMLAttributes<HTMLDivElement> {
  buttons?: boolean;
  ref?: Ref<HTMLDivElement>;
}

export function WindowSummary({ buttons = false, className = "", ...rest }: WindowSummaryProps) {
  return <div {...rest} data-buttons={buttons ? "" : undefined} className={className ? `win-summary ${className}` : "win-summary"} />;
}

interface FigureProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  label?: ReactNode;
  tone?: FigureTone;
  children: ReactNode;
}

export function Figure({ label, tone, className = "", children, ...rest }: FigureProps) {
  return (
    <span {...rest} className={className ? `win-figure ${className}` : "win-figure"}>
      {label !== undefined && <span className="win-figure-label">{label}</span>}
      <b className="win-figure-value" data-tone={tone}>{children}</b>
    </span>
  );
}

interface TextButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "aria-pressed" | "aria-expanded"> {
  pressed?: boolean;
  expanded?: boolean;
  tone?: TextButtonTone;
  ref?: Ref<HTMLButtonElement>;
}

export function TextButton({ pressed, expanded, tone, className = "", ...rest }: TextButtonProps) {
  return (
    <button
      {...rest}
      type="button"
      aria-pressed={pressed}
      aria-expanded={expanded}
      data-tone={tone}
      className={className ? `win-text-btn ${className}` : "win-text-btn"}
    />
  );
}

interface FigureButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> {
  label?: ReactNode;
  tone?: FigureTone;
  children: ReactNode;
}

export function FigureButton({ label, tone, className = "", children, ...rest }: FigureButtonProps) {
  return (
    <button {...rest} type="button" className={className ? `win-figure win-figure-btn ${className}` : "win-figure win-figure-btn"}>
      {label !== undefined && <span className="win-figure-label">{label}</span>}
      <b className="win-figure-value" data-tone={tone}>{children}</b>
    </button>
  );
}
