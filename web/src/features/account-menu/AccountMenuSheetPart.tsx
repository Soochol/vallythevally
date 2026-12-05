import type { MutableRefObject } from "react";
import { AccountMenuBody } from "./AccountMenu";
import { useAccountMenuView } from "./useAccountMenuView";

export function AccountMenuSheetPart({ onDone, escapeRef }: { onDone(): void; escapeRef?: MutableRefObject<(() => boolean) | null> }) {
  const view = useAccountMenuView();
  if (view === null) return null;
  return (
    <section aria-label="계정" className="acct-sheet-part">
      <AccountMenuBody view={view} onDone={onDone} showReplay={false} sheet escapeRef={escapeRef} />
    </section>
  );
}
