import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { WarningIcon } from "../../ui/icons";
import { isPageShown, pathOfPage } from "../page-rail/pages";
import { ERROR_REPORT_LABEL, ERROR_REPORT_STATE } from "../requests/composeState";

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
