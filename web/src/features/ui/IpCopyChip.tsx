import { useState } from "react";
import { KIWOOM_PORTAL_STEPS } from "../../lib/kiwoomPortal";

export function useClipboardCopy() {
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const copy = async (text: string, clipboard: Clipboard = navigator.clipboard) => {
    try {
      await clipboard.writeText(text);
      setCopiedText(text);
    } catch {
      setCopiedText(null);
    }
  };
  return { copiedText, copy };
}

export function IpCopyChip({ ip, copied, onCopy }: { ip: string; copied: boolean; onCopy(ip: string, clipboard?: Clipboard): void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="select-text flex h-[var(--ctl-m)] min-w-0 items-center rounded-m border border-[var(--line-strong)] bg-bg px-[var(--ui-btn-px,var(--s3))] font-mono text-m text-text phone:min-h-[var(--touch-min)]">
        {ip}
      </span>
      <button type="button" className="btn" onClick={(event) => onCopy(ip, event.currentTarget.ownerDocument.defaultView?.navigator.clipboard)}>
        {copied ? "복사됨" : "복사"}
      </button>
    </div>
  );
}

export function KiwoomPortalSteps() {
  return (
    <>
      <ol className="flex list-decimal flex-col gap-1 pl-5 text-m text-text-2">
        {KIWOOM_PORTAL_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="text-s text-text-3">메뉴 이름은 실제 화면과 다를 수 있습니다.</p>
    </>
  );
}
