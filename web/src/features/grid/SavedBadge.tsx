import { useEffect, useRef, useState } from "react";
import { useServerTime } from "../status/useServerTime";
import { type ChartSource, savedBadgeText, savedDetailLines } from "../../api/savedSource";

export function SavedBadge({ source }: { source: ChartSource }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const now = useServerTime("second");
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
        data-testid="saved-badge"
        aria-expanded={open}
        className="inline-flex h-6 flex-none items-center gap-1 rounded-s border border-warning px-1.5 text-xs text-warning"
        onClick={() => setOpen((v) => !v)}
      >
        {savedBadgeText(source.saved)}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="저장 자료 안내"
          data-testid="saved-badge-detail"
          className="absolute left-0 top-7 z-[20] w-64 whitespace-normal rounded-m border border-line bg-surface px-3 py-2 text-s text-text shadow-dialog"
        >
          <ul className="flex flex-col gap-1">
            {savedDetailLines(source, now).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </span>
  );
}
