import { type ReactNode, useEffect } from "react";
import { BrandWordmark } from "../brand";
import { BrandIcon } from "../../ui/icons";
import { StepRail } from "./StepRail";
import type { WizardFacts, WizardStep, WizardStepId } from "../../vault-client/keyFlow";

interface WizardShellProps {
  titleId?: string;
  kicker: string;
  title: string;
  subtitle?: string;
  steps: readonly WizardStep[];
  current: WizardStepId;
  facts: WizardFacts;
  allowClose: boolean;
  onClose(): void;
  onLater?: () => void;
  onPrev?: () => void;
  footerActions?: ReactNode;
  children: ReactNode;
}

export function WizardShell({
  titleId = "setup-wizard-title",
  kicker,
  title,
  subtitle,
  steps,
  current,
  facts,
  allowClose,
  onClose,
  onLater,
  onPrev,
  footerActions,
  children,
}: WizardShellProps) {
  useEffect(() => {
    if (!allowClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowClose, onClose]);

  const stepLabel = steps.find((step) => step.id === current)?.label ?? title;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-[var(--z-modal)] overflow-y-auto bg-bg">
      <div className="mx-auto flex min-h-full w-full flex-col items-center gap-4 px-4 py-6 md:py-8">
        <header className="flex w-full max-w-140 items-center justify-between">
          <span className="flex items-center gap-2 text-l">
            <span className="text-accent"><BrandIcon size={24} /></span>
            <BrandWordmark />
          </span>
          {onLater && (
            <button type="button" className="btn" onClick={onLater}>
              나중에 하기
            </button>
          )}
        </header>
        <section className="flex w-full max-w-140 flex-col gap-4 rounded-l bg-surface p-4 md:p-6">
          <StepRail steps={steps} current={current} facts={facts} />
          <div className="flex flex-col gap-1">
            <h1 id={titleId} className="text-s font-semibold text-text-2">{kicker}</h1>
            <h2 className="text-h font-semibold">{title}</h2>
            {subtitle && <p className="text-m text-text-2">{subtitle}</p>}
          </div>
          <div role="group" aria-label={stepLabel} className="flex flex-col gap-4">
            {children}
          </div>
          <div className="flex items-center gap-2 border-t border-line pt-4">
            {onPrev && (
              <button type="button" className="btn" onClick={onPrev}>
                이전
              </button>
            )}
            <span className="flex-1" />
            {footerActions}
          </div>
        </section>
      </div>
    </div>
  );
}
