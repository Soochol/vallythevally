import { useOpsPendingRequestsCount } from "../../api/opsRequestsSummary";
import { formatBadgeCount } from "../community/badgeCount";

export function OpsRailBadge() {
  const count = useOpsPendingRequestsCount(true);
  if (count <= 0) return null;
  return <span className="page-rail-badge num">{formatBadgeCount(count)}</span>;
}
