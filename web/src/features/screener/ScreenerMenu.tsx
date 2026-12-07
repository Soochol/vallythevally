import { type ReactNode, useRef, useState } from "react";
import { Menu, type MenuItem } from "../menu/Menu";

export function ScreenerMenu({ label, children, items, className = "" }: { label: string; children: ReactNode; items: readonly MenuItem[]; className?: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return <span ref={root} className="inline-flex min-w-0">
    <button type="button" data-chart-control aria-label={label} aria-haspopup="menu" aria-expanded={open} className={`tb-btn h-[calc(var(--ctrl-xs)+var(--size-4))] min-w-0 gap-1 px-[var(--ctrl-gap-s)] text-[var(--ctrl-fs-s)] phone:h-11 phone:min-w-11 ${className}`} onClick={() => setOpen(!open)}>{children}</button>
    {open && <Menu label={label} root={root} items={items} className="max-h-[60vh] overflow-auto" onClose={() => setOpen(false)} />}
  </span>;
}
