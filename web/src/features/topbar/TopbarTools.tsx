import type { ReactNode } from "react";
import { useIsVisitor } from "../../stores/persist";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { FindButton } from "./FindButton";
import { TopbarClock } from "./TopbarClock";

interface TopbarToolsProps {
  readonly findName?: string;
  readonly onFind: () => void;
  readonly lead?: ReactNode;
  readonly account: ReactNode;
}

export function TopbarTools({ findName, onFind, lead, account }: TopbarToolsProps) {
  const visitor = useIsVisitor();
  const profileShowsAlerts = useAccountMenuView() !== null && !visitor;
  return (
    <div className="page-topbar-end">
      {lead}
      <FindButton label="종목 찾기" name={findName} onClick={onFind} />
      <TopbarClock />
      {profileShowsAlerts ? <span className="shell-alert-slot" aria-hidden="true" /> : <ShellAlertButton variant="desktop" />}
      {account}
    </div>
  );
}
