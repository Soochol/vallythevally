import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import type { KiwoomLinkProblem } from "../../api/generated/KiwoomLinkProblem";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { isBroker } from "../../vault/brokerKeys";
import type { VaultFailure } from "../../vault/protocol";

export type WizardMode = "public" | "local";

export type WizardStepId = "broker" | "prepare" | "keys" | "storage" | "connect" | "setup";

export interface WizardStep {
  readonly id: WizardStepId;
  readonly label: string;
}

export type WizardStepMark = "done" | "current" | "later" | "upcoming";

export type WizardRefusal =
  | "ip_not_registered"
  | "key_rejected"
  | "broker_unavailable"
  | "gateway_unavailable"
  | "key_in_use"
  | "busy"
  | "cell_full"
  | "signed_out"
  | "unknown";

export type StorageChoice = "local" | "sync";

export interface WizardFacts {
  readonly brokerChosen?: boolean;
  readonly ipConfirmed: boolean;
  readonly keysStored: boolean;
  readonly storageChosen: StorageChoice | null;
  readonly connected: boolean;
  readonly lastFailure: WizardRefusal | null;
  readonly needsSetupChoice?: boolean;
}

export type IpToRegister =
  | { readonly kind: "gateway"; readonly ips: readonly string[]; readonly assignment: "register_all" }
  | { readonly kind: "gateway_unavailable" }
  | { readonly kind: "local"; readonly ip: string | null; readonly checkedAt: number | null; readonly registeredIp: string | null; readonly differs: boolean };

const STEP_BROKER: WizardStep = { id: "broker", label: "증권사 고르기" };
const STEP_PREPARE: WizardStep = { id: "prepare", label: "준비·IP 등록" };
const STEP_KEYS: WizardStep = { id: "keys", label: "키 입력" };
const STEP_STORAGE: WizardStep = { id: "storage", label: "보관·동기화" };
const STEP_CONNECT: WizardStep = { id: "connect", label: "연결 테스트" };
const STEP_SETUP: WizardStep = { id: "setup", label: "셋업 고르기" };

const PUBLIC_STEPS: readonly WizardStep[] = [STEP_BROKER, STEP_PREPARE, STEP_KEYS, STEP_STORAGE, STEP_CONNECT];
const LOCAL_STEPS: readonly WizardStep[] = [STEP_PREPARE, STEP_KEYS, STEP_CONNECT];
const LOCAL_CHOICE_STEPS: readonly WizardStep[] = [STEP_PREPARE, STEP_KEYS, STEP_CONNECT, STEP_SETUP];

export const MARK_TEXT: Record<WizardStepMark, string> = {
  done: "끝",
  current: "지금",
  later: "나중에",
  upcoming: "",
};

export const STEP_TITLE: Record<WizardStepId, string> = {
  broker: "증권사를 고릅니다",
  prepare: "키움 포털에서 키를 받고 IP를 등록합니다",
  keys: "앱키와 시크릿을 붙여넣습니다",
  storage: "키를 어디에 보관할지 고릅니다",
  connect: "키움에 연결해 계좌를 확인합니다",
  setup: "셋업을 고릅니다",
};

const PREPARE_TASK = {
  must_register: "키를 받고 IP를 등록합니다",
  unconfirmed: "키를 받고 IP를 확인합니다",
  not_required: "키를 받습니다",
} as const;

export function brokerNeedsIpRegistration(broker: Broker): boolean {
  return BROKER_PROFILE[broker].egress === "must_register";
}

export function stepTitle(step: WizardStepId, broker: Broker | null): string {
  if (broker === null) {
    if (step === "prepare") return "증권사 포털에서 키를 받고 IP를 등록합니다";
    if (step === "connect") return "증권사에 연결해 계좌를 확인합니다";
    return STEP_TITLE[step];
  }
  const { shortName } = BROKER_GUIDE[broker];
  if (step === "prepare") return `${shortName} 포털에서 ${PREPARE_TASK[BROKER_PROFILE[broker].egress]}`;
  if (step === "connect") return `${shortName}에 연결해 계좌를 확인합니다`;
  return STEP_TITLE[step];
}

export function stepsFor(mode: WizardMode, withSetupChoice = false): readonly WizardStep[] {
  if (mode === "public") return PUBLIC_STEPS;
  return withSetupChoice ? LOCAL_CHOICE_STEPS : LOCAL_STEPS;
}

export function isStepDone(id: WizardStepId, facts: WizardFacts): boolean {
  switch (id) {
    case "broker":
      return facts.brokerChosen === true || facts.keysStored || facts.connected;
    case "prepare":
      return facts.ipConfirmed || facts.connected;
    case "keys":
      return facts.keysStored || facts.connected;
    case "storage":
      return facts.storageChosen !== null;
    case "connect":
      return facts.connected;
    case "setup":
      return !facts.needsSetupChoice;
  }
}

export function stepMark(steps: readonly WizardStep[], id: WizardStepId, current: WizardStepId, facts: WizardFacts): WizardStepMark {
  if (id === current) return "current";
  const targetIndex = steps.findIndex((step) => step.id === id);
  const currentIndex = steps.findIndex((step) => step.id === current);
  if (targetIndex > currentIndex) return "upcoming";
  return isStepDone(id, facts) ? "done" : "later";
}

export function canAdvanceStep(id: WizardStepId, facts: WizardFacts): boolean {
  switch (id) {
    case "broker":
      return isStepDone("broker", facts);
    case "prepare":
      return isStepDone("prepare", facts);
    case "keys":
      return isStepDone("keys", facts);
    case "storage":
      return isStepDone("storage", facts);
    case "connect":
      return facts.connected;
    case "setup":
      return !facts.needsSetupChoice;
  }
}

export function nextWizardStep(steps: readonly WizardStep[], current: WizardStepId): WizardStepId {
  const index = steps.findIndex((step) => step.id === current);
  if (index < 0) return steps[0]!.id;
  return steps[Math.min(steps.length - 1, index + 1)]!.id;
}

export function prevWizardStep(steps: readonly WizardStep[], current: WizardStepId): WizardStepId {
  const index = steps.findIndex((step) => step.id === current);
  if (index <= 0) return steps[0]!.id;
  return steps[index - 1]!.id;
}

export function resumeStep(mode: WizardMode, facts: WizardFacts): WizardStepId {
  if (mode === "local" && facts.needsSetupChoice && facts.connected) return "setup";
  if (facts.connected) return "connect";
  if (facts.lastFailure !== null && facts.keysStored) return "connect";
  if (facts.keysStored) {
    if (mode === "public" && facts.storageChosen === null) return "storage";
    return "connect";
  }
  if (mode === "public" && facts.brokerChosen !== true) return "broker";
  if (facts.ipConfirmed) return "keys";
  return "prepare";
}

export function resumeStepNumber(mode: WizardMode, facts: WizardFacts, withSetupChoice = false): number {
  const steps = stepsFor(mode, withSetupChoice);
  const target = resumeStep(mode, facts);
  const index = steps.findIndex((step) => step.id === target);
  return index >= 0 ? index + 1 : 1;
}

export function refusalFromLocalProblem(
  problem: KiwoomLinkProblem | null,
  message = "",
  broker: Broker = "kiwoom",
  needsAcknowledgement = false,
): WizardRefusal {
  if (broker === "kis" && problem === "network" && message.includes("OPSP8996")) return "key_in_use";
  if (
    needsAcknowledgement &&
    problem !== "keyNeedsCheck" &&
    problem !== "tokenFileUnusable" &&
    problem !== "keyFileUnusable" &&
    problem !== "pathStopped"
  ) {
    return "ip_not_registered";
  }
  switch (problem) {
    case "authBlocked8050":
      return "ip_not_registered";
    case "keyNeedsCheck":
      return "key_rejected";
    case "network":
    case "upstreamNotAnswering":
    case "issueIntervalWait":
    case "authUncertain":
      return "broker_unavailable";
    case "tokenFileUnusable":
    case "keyFileUnusable":
    case "pathStopped":
    case null:
      return "unknown";
  }
}

export function refusalFromVaultFailure(code: VaultFailure | "ticket"): WizardRefusal {
  switch (code) {
    case "ip_not_registered":
      return "ip_not_registered";
    case "key_rejected":
      return "key_rejected";
    case "broker_unavailable":
      return "broker_unavailable";
    case "gateway_unreachable":
    case "gateway_key_untrusted":
      return "gateway_unavailable";
    case "key_in_use":
      return "key_in_use";
    case "busy":
      return "busy";
    case "cell_full":
      return "cell_full";
    case "not_signed_in":
    case "account_mismatch":
    case "ticket":
    case "bad_ticket":
      return "signed_out";
    case "cancelled":
    case "reset_requested":
    case "wrong_password":
    case "weak_kdf":
    case "bad_blob":
    case "bad_lease":
    case "no_keys":
    case "rejected":
    case "ip_check_failed":
    case "unsupported":
    case "unknown_command":
      return "unknown";
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

export function publicConnectFailureStage(code: VaultFailure | "ticket"): number {
  switch (code) {
    case "ticket":
    case "bad_ticket":
    case "not_signed_in":
    case "account_mismatch":
      return 0;
    case "gateway_key_untrusted":
      return 1;
    case "gateway_unreachable":
    case "key_in_use":
    case "busy":
    case "cell_full":
    case "no_keys":
    case "bad_lease":
      return 2;
    case "ip_not_registered":
    case "key_rejected":
    case "broker_unavailable":
    case "rejected":
    case "ip_check_failed":
    case "cancelled":
    case "reset_requested":
    case "wrong_password":
    case "weak_kdf":
    case "bad_blob":
    case "unsupported":
    case "unknown_command":
      return 3;
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

export const WIZARD_PROGRESS_STORAGE_KEY = "tikk.key-wizard.v1";

export const wizardProgressKey = (accountId: string): string => `${WIZARD_PROGRESS_STORAGE_KEY}.${accountId}`;

export interface WizardStoredProgress {
  readonly broker?: Broker | null;
  readonly ipConfirmedAt: number | null;
  readonly storageChosen: StorageChoice | null;
}

const EMPTY_PROGRESS: WizardStoredProgress = { broker: null, ipConfirmedAt: null, storageChosen: null };

export function parseWizardProgress(raw: string | null): WizardStoredProgress {
  if (!raw) return EMPTY_PROGRESS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return EMPTY_PROGRESS;
    const ipConfirmedAt = typeof parsed.ipConfirmedAt === "number" && Number.isFinite(parsed.ipConfirmedAt) ? parsed.ipConfirmedAt : null;
    const storageChosen = parsed.storageChosen === "local" || parsed.storageChosen === "sync" ? parsed.storageChosen : null;
    const broker = isBroker(parsed.broker) ? parsed.broker : null;
    return { broker, ipConfirmedAt, storageChosen };
  } catch {
    return EMPTY_PROGRESS;
  }
}

export function readWizardProgress(
  accountId: string | null | undefined,
  storage: Pick<Storage, "getItem"> | null = typeof sessionStorage === "undefined" ? null : sessionStorage,
): WizardStoredProgress {
  if (!accountId) return EMPTY_PROGRESS;
  try {
    return parseWizardProgress(storage?.getItem(wizardProgressKey(accountId)) ?? null);
  } catch {
    return EMPTY_PROGRESS;
  }
}

export function writeWizardProgress(
  accountId: string | null | undefined,
  progress: WizardStoredProgress,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = typeof sessionStorage === "undefined" ? null : sessionStorage,
): void {
  if (!accountId) return;
  try {
    storage?.removeItem(WIZARD_PROGRESS_STORAGE_KEY);
    storage?.setItem(wizardProgressKey(accountId), JSON.stringify({ broker: progress.broker ?? null, ipConfirmedAt: progress.ipConfirmedAt, storageChosen: progress.storageChosen }));
  } catch {
    return;
  }
}

export function clearWizardProgress(
  accountId: string | null | undefined,
  storage: Pick<Storage, "removeItem"> | null = typeof sessionStorage === "undefined" ? null : sessionStorage,
): void {
  if (!accountId) return;
  try {
    storage?.removeItem(WIZARD_PROGRESS_STORAGE_KEY);
    storage?.removeItem(wizardProgressKey(accountId));
  } catch {
    return;
  }
}
