import type { ReactNode } from "react";

interface ControlBarProps {
  label: string;
  children: ReactNode;
  meta?: ReactNode;
  below?: ReactNode;
  wide?: boolean;
  xray?: "on" | "off";
}

export function ControlBar({ label, children, meta, below, wide = true, xray }: ControlBarProps) {
  return (
    <section
      className={wide ? "etf-card etf-card-wide etf-controls" : "etf-card etf-controls"}
      data-kind="controls"
      data-xray={xray}
      aria-label={label}
    >
      <div className="etf-controls-row">
        {children}
        {meta !== undefined && <div className="etf-controls-meta">{meta}</div>}
      </div>
      {below}
    </section>
  );
}
