import { useEffect } from "react";
import { create } from "zustand";
import type { AccountStatus } from "../../api/generated/AccountStatus";

const LOGIN_MARKER = "vv.login-started";

let startedInThisDocument = false;

export function markLoginStarted(): void {
  startedInThisDocument = true;
  try {
    sessionStorage.setItem(LOGIN_MARKER, "1");
  } catch {
    return;
  }
}

function takeLoginMarker(keep: boolean): boolean {
  try {
    const marked = sessionStorage.getItem(LOGIN_MARKER) !== null;
    if (marked && !keep) sessionStorage.removeItem(LOGIN_MARKER);
    return marked;
  } catch {
    return false;
  }
}

export type LoginReturn = "open" | "wait" | "none";

export function loginReturn(status: AccountStatus, marked: boolean): LoginReturn {
  if (!marked) return "none";
  if (status.state === "signed_in") return "open";
  return status.state === "owner_mismatch" ? "wait" : "none";
}

export const needsChoice = (status: AccountStatus | null): boolean => status?.state === "signed_in" && status.sync.state === "needs_choice";

export const wizardVisible = (status: AccountStatus | null, open: boolean): boolean => status?.state === "signed_in" && (open || needsChoice(status));

interface WizardStore {
  open: boolean;
  autoOpened: boolean;
  show(): void;
  showAuto(): void;
  hide(): void;
}

export const useWizardStore = create<WizardStore>()((set) => ({
  open: false,
  autoOpened: false,
  show: () => set({ open: true, autoOpened: false }),
  showAuto: () => set({ open: true, autoOpened: true }),
  hide: () => set({ open: false, autoOpened: false }),
}));

export function openKeyWizard(): void {
  useWizardStore.getState().show();
}

export function useWizardOpening(status: AccountStatus | null): void {
  const showAuto = useWizardStore((s) => s.showAuto);
  const state = status?.state;
  const choosing = needsChoice(status);
  useEffect(() => {
    if (!status || startedInThisDocument) return;
    const marked = takeLoginMarker(status.state === "owner_mismatch");
    if (loginReturn(status, marked) === "open") showAuto();
  }, [state]);
  useEffect(() => {
    if (choosing) showAuto();
  }, [choosing, showAuto]);
}
