import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import {
  canAdvanceStep,
  isSkippableStep,
  isStepDone,
  MARK_TEXT,
  nextWizardStep,
  prevWizardStep,
  resumeStep,
  stepMark as coreStepMark,
  stepsFor,
  type WizardStep,
  type WizardStepId,
  type WizardStepMark,
} from "../key-wizard/flow";
import { localWizardFacts } from "./localDriver";

export type { WizardStep, WizardStepId, WizardStepMark as StepMark };
export { MARK_TEXT };

export interface StepFacts {
  link: KiwoomLinkStatus;
  portalIpConfirmed: boolean;
  needsSetupChoice?: boolean;
}

export const wizardSteps = (withChoice: boolean): readonly WizardStep[] => stepsFor("local", withChoice);

export const isSkippable = (id: WizardStepId): boolean => isSkippableStep(id);

export function firstStep(link: KiwoomLinkStatus, choosing: boolean, portalIpConfirmed = false): WizardStepId {
  return resumeStep("local", localWizardFacts(link, portalIpConfirmed, choosing));
}

export const nextStep = (id: WizardStepId, withChoice: boolean): WizardStepId => nextWizardStep(wizardSteps(withChoice), id);

export const previousStep = (id: WizardStepId, withChoice = false): WizardStepId => prevWizardStep(wizardSteps(withChoice), id);

export const isDone = (id: WizardStepId, facts: StepFacts): boolean =>
  isStepDone(id, localWizardFacts(facts.link, facts.portalIpConfirmed, facts.needsSetupChoice ?? false));

export const stepMark = (steps: readonly WizardStep[], id: WizardStepId, current: WizardStepId, facts: StepFacts): WizardStepMark =>
  coreStepMark(steps, id, current, localWizardFacts(facts.link, facts.portalIpConfirmed, facts.needsSetupChoice ?? false));

export const canAdvance = (id: WizardStepId, facts: StepFacts): boolean =>
  canAdvanceStep(id, localWizardFacts(facts.link, facts.portalIpConfirmed, facts.needsSetupChoice ?? false));
