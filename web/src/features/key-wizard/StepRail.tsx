import { MARK_TEXT, stepMark, type WizardFacts, type WizardStep, type WizardStepId } from "./flow";

interface StepRailProps {
  steps: readonly WizardStep[];
  current: WizardStepId;
  facts: WizardFacts;
}

export function StepRail({ steps, current, facts }: StepRailProps) {
  const columns = steps.length === 5 ? "grid-cols-5" : steps.length === 4 ? "grid-cols-4" : "grid-cols-3";
  return (
    <ol aria-label="설정 단계" className={`grid gap-2 ${columns}`}>
      {steps.map((step, index) => {
        const mark = stepMark(steps, step.id, current, facts);
        return (
          <li
            key={step.id}
            aria-current={mark === "current" ? "step" : undefined}
            data-mark={mark}
            className="flex min-w-0 flex-col gap-1 break-keep text-s text-text-3 data-[mark=current]:font-semibold data-[mark=current]:text-accent data-[mark=done]:text-success data-[mark=later]:text-warning"
          >
            <span aria-hidden="true" className="h-1 rounded-round bg-current opacity-60" />
            <span>{index + 1}. {step.label}</span>
            <span className="min-h-4 text-xs">{MARK_TEXT[mark]}</span>
          </li>
        );
      })}
    </ol>
  );
}
