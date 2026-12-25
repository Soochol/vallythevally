import { lazy, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { VENUE_LABEL, VENUES } from "../../lib/venue";
import { useIsOperator } from "../../session/session";
import { useUiStore, useVenue } from "../../stores/ui";
import { SlidersIcon } from "../../ui/icons";
import { isPageShown, pathOfPage } from "../page-rail/pages";

const OpsPendingBadge = lazy(() => import("../ops/OpsRailBadge").then((module) => ({ default: module.OpsRailBadge })));

export function AccountOpsLink({ onDone }: { readonly onDone: () => void }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  if (!isPageShown("ops", publicMode, { operator })) return null;
  return (
    <Link to={pathOfPage("ops")} role="menuitem" className="acct-item" onClick={onDone}>
      <span className="acct-item-label"><span className="acct-item-glyph" aria-hidden="true"><SlidersIcon size={16} /></span>운영</span>
      <Suspense fallback={null}>
        <OpsPendingBadge />
      </Suspense>
    </Link>
  );
}

export function AccountVenueBlock() {
  const venue = useVenue();
  const setVenue = useUiStore((s) => s.setVenue);
  return (
    <div className="acct-theme-block">
      <span aria-hidden="true" className="acct-theme-label">거래소</span>
      <div role="group" aria-label="거래소" className="acct-venue">
        {VENUES.map((value) => (
          <button key={value} type="button" role="menuitemradio" aria-checked={venue === value} className="acct-venue-item" onClick={() => setVenue(value)}>
            {VENUE_LABEL[value]}
          </button>
        ))}
      </div>
    </div>
  );
}
