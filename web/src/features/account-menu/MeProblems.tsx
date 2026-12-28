import { ActionButton, AlertDetails, AlertText } from "../status/ShellAlertPanel";
import type { ProfileProblem } from "./profileProblems";

function ProblemCard({ problem: { level, alert }, onClose }: { readonly problem: ProfileProblem; readonly onClose: () => void }) {
  return (
    <section aria-label={alert.id === "link" ? "시세 연결" : alert.label} className="me-problem" data-level={level} data-alert={alert.id}>
      <div className="me-problem-head">
        <div className="me-problem-text">
          <b>{alert.title}</b>
          <AlertText alert={alert} />
          {alert.reconnecting && <p className="shell-alert-meta">다시 연결하는 중</p>}
        </div>
        {alert.action !== null && <ActionButton action={alert.action} onClose={onClose} />}
      </div>
      <AlertDetails alert={alert} onClose={onClose} />
    </section>
  );
}

export function MeProblems({ problems, onClose }: { readonly problems: readonly ProfileProblem[]; readonly onClose: () => void }) {
  return (
    <div role="group" aria-label="지금 문제" className="me-problems" data-testid="shell-alert-panel">
      {problems.map((problem) => <ProblemCard key={problem.alert.id} problem={problem} onClose={onClose} />)}
    </div>
  );
}
