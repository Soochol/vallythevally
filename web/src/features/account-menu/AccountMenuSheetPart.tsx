import { AccountMenuBody } from "./AccountMenu";
import { useAccountMenuView } from "./useAccountMenuView";

export function AccountMenuSheetPart({ onDone }: { onDone(): void }) {
  const view = useAccountMenuView();
  if (view === null) return null;
  return (
    <section aria-label="계정" className="acct-sheet-part">
      <AccountMenuBody view={view} onDone={onDone} showReplay={false} sheet />
    </section>
  );
}
