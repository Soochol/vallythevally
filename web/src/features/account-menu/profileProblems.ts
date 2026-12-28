import { usePublicMode } from "../../api/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useConnectionView } from "../status/ConnectionIndicator";
import { connectionNotice, type ConnectionView } from "../status/connectionView";
import { byUrgency, QUIET, type ShellAlert, type ShellAlertAction, type ShellAlertId, useShellAlerts } from "../status/shellAlerts";
import { useConnectKiwoom } from "../status/useConnectKiwoom";
import { openSystemSettings } from "../system-settings/open";
import type { AccountMenuView } from "./accountMenuView";

export type ProblemLevel = "named" | "dot" | "note";

export interface ProfileProblem {
  readonly level: ProblemLevel;
  readonly alert: ShellAlert;
}

type Quote = AccountMenuView["key"];

export interface ProblemInput {
  readonly alerts: readonly ShellAlert[];
  readonly quote: Quote;
  readonly connection: ConnectionView;
  readonly publicMode: boolean;
  readonly connectAction: ShellAlertAction | null;
  readonly connectError: string | null;
  readonly linkFailed: boolean;
}

const NAMED_ALERTS: ReadonlySet<ShellAlertId> = new Set<ShellAlertId>(["orders", "device", "ip", "key", "stopped", "connection", "realtime"]);
const LEVELS: readonly ProblemLevel[] = ["named", "dot", "note"];
const LEVEL_OF_TONE = { red: "named", amber: "dot", gray: "note", mint: "note" } as const satisfies Record<ConnectionView["tone"], ProblemLevel>;

const keySettingsAction = (label: string): ShellAlertAction => ({ label, run: () => openSystemSettings("kiwoom"), closeOnRun: true });

function quoteProblem(quote: Quote): ProfileProblem | null {
  if (quote.action === null && quote.tone !== "amber" && quote.tone !== "red") return null;
  const action = quote.action === null ? null : keySettingsAction(quote.action === "register" ? "키 등록 시작" : "고치기");
  return {
    level: LEVEL_OF_TONE[quote.tone],
    alert: { ...QUIET, id: "link", tone: quote.tone === "red" ? "danger" : "warning", label: quote.title, title: quote.title, text: quote.detail ?? "", action },
  };
}

function linkProblem({ alerts, quote, connection, publicMode, connectAction, connectError, linkFailed }: ProblemInput): ProfileProblem | null {
  const alerted = (...ids: readonly ShellAlertId[]) => alerts.some((alert) => ids.includes(alert.id));
  if (alerted("stopped")) return null;
  const alreadyTold = alerted("orders", "realtime", "outage");
  if (publicMode) return alerted("ip", "key") || (alreadyTold && quote.action === null) ? null : quoteProblem(quote);
  if (connection.tone === "red" || connection.tone === "mint" || connection.text === "") return null;
  if (connection.tone === "gray" && quote.action === "register") return quoteProblem(quote);
  const action = connectAction ?? (linkFailed && connection.notice === undefined ? keySettingsAction("고치기") : null);
  if (alreadyTold && action === null) return null;
  const { title, detail } = connectionNotice(connection);
  return {
    level: LEVEL_OF_TONE[connection.tone],
    alert: { ...QUIET, id: "link", tone: "warning", label: title, title, text: detail, meta: connectAction === null ? null : connectError, action },
  };
}

export function profileProblems(input: ProblemInput): readonly ProfileProblem[] {
  const link = linkProblem(input);
  const alerts = byUrgency([...input.alerts, link?.alert ?? null]);
  const problems = alerts.map((alert): ProfileProblem => {
    if (alert === link?.alert) return link;
    const fixable = alert.id === "connection" && alert.action === null && input.quote.action === "fix";
    return { level: NAMED_ALERTS.has(alert.id) ? "named" : "dot", alert: fixable ? { ...alert, action: keySettingsAction("고치기") } : alert };
  });
  return problems.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

export function useProfileProblems(quote: Quote): readonly ProfileProblem[] {
  const alerts = useShellAlerts();
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const linkFailed = useKiwoomLinkStore((s) => s.status?.state === "failed");
  const { busy, error, connect } = useConnectKiwoom();
  const { action } = connection;
  const connectAction = action === null || action.kind === "restart" ? null : { label: action.label, run: connect, enabled: action.enabled && !busy };
  return profileProblems({ alerts, quote, connection, publicMode, connectAction, connectError: error, linkFailed });
}
