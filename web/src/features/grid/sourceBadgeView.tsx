import { useEffect, useRef, useState } from "react";
import { SavedBadge } from "./SavedBadge";
import type { ChartSource } from "./savedSource";
import { badgeOrigin, SECONDARY_BADGE_TEXT, SECONDARY_DETAIL_LINES } from "./sourceBadge";

function SecondaryBadge() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <span ref={root} className="relative inline-flex">
      <button
        type="button"
        data-testid="secondary-badge"
        aria-expanded={open}
        className="inline-flex h-6 flex-none items-center gap-1 rounded-s border border-line px-1.5 text-xs text-text-2"
        onClick={() => setOpen((v) => !v)}
      >
        {SECONDARY_BADGE_TEXT}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="보조 시세 안내"
          data-testid="secondary-badge-detail"
          className="absolute left-0 top-7 z-[20] w-64 whitespace-normal rounded-m border border-line bg-surface px-3 py-2 text-s text-text shadow-dialog"
        >
          <ul className="flex flex-col gap-1">
            {SECONDARY_DETAIL_LINES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </span>
  );
}

export function SourceBadge({ source, feedSecondary }: { source: ChartSource | null; feedSecondary: boolean }) {
  const origin = badgeOrigin(source, feedSecondary);
  if (origin === "saved" && source !== null) return <SavedBadge source={source} />;
  if (origin === "kis") return <SecondaryBadge />;
  return null;
}
