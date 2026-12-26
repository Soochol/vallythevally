import type { ReactNode } from "react";
import { type CustomCodeTarget, useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";

export function CodeButton({ target, className = "ia-more", children = "코드 열기" }: { target: CustomCodeTarget | null; className?: string; children?: ReactNode }) {
  if (!target) return null;
  return <button type="button" className={`${className} phone:hidden`} aria-label="코드 열기" onClick={() => useCustomIndicatorPanel.getState().openCode(target)}>{children}</button>;
}
