import type { ReactNode } from "react";
import { type CodeTarget, useCodePanel } from "../../stores/codePanel";

export function CodeButton({ target, className = "ia-more", children = "코드 열기" }: { target: CodeTarget | null; className?: string; children?: ReactNode }) {
  if (!target) return null;
  return <button type="button" className={`${className} phone:hidden`} aria-label="코드 열기" onClick={() => useCodePanel.getState().openCode(target)}>{children}</button>;
}
