import type { ReactNode } from "react";

export type TipTone = "up" | "down" | "flat" | "warning";

export const TipTitle = ({ children }: { readonly children: ReactNode }) => <b className="tip-title">{children}</b>;

export const TipText = ({ tone, children }: { readonly tone?: TipTone; readonly children: ReactNode }) => <span className="tip-text" data-tone={tone}>{children}</span>;

export const TipNote = ({ children }: { readonly children: ReactNode }) => <small className="tip-note">{children}</small>;

export function TipRow({ name, tone, children }: { readonly name: ReactNode; readonly tone?: TipTone; readonly children: ReactNode }) {
  return (
    <span className="tip-row">
      <span>{name}</span> <b data-tone={tone}>{children}</b>
    </span>
  );
}
