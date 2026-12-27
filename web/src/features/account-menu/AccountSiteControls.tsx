import { lazy, Suspense } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { VENUE_LABEL, VENUES } from "../../lib/venue";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useUiStore, useVenue } from "../../stores/ui";
import { SlidersIcon, WarningIcon } from "../../ui/icons";
import { isPageShown, pathOfPage } from "../page-rail/pages";
import { ERROR_REPORT_LABEL, ERROR_REPORT_STATE } from "../requests/composeState";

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

export function AccountReportLink({ onDone }: { readonly onDone: () => void }) {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  if (!isPageShown("requests", publicMode, { signedIn })) return null;
  return (
    <Link to={pathOfPage("requests")} state={ERROR_REPORT_STATE} role="menuitem" className="acct-item" onClick={onDone}>
      <span className="acct-item-label"><span className="acct-item-glyph" aria-hidden="true"><WarningIcon size={16} /></span>{ERROR_REPORT_LABEL}</span>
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
