import type { ReactNode } from "react";
import { AlertBell } from "../alert-center/AlertBell";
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
  return (
    <div className="page-topbar-end">
      {lead}
      <FindButton label="종목 찾기" name={findName} onClick={onFind} />
      <TopbarClock />
      <ShellAlertButton variant="desktop" />
      <AlertBell />
      {account}
    </div>
  );
}
