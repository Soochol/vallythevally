import { brokerNeedsIpRegistration, type WizardFacts, type WizardRefusal, type WizardStoredProgress } from "../features/key-wizard/flow";
import type { VaultStatus } from "../vault/protocol";

export const PUBLIC_CONNECT_STAGES: readonly string[] = [
  "로그인 확인",
  "게이트웨이 키 확인",
  "키 봉투 보냄",
  "증권사 토큰 발급",
  "계좌 읽기",
];

export function publicWizardFacts(
  status: VaultStatus | null,
  progress: WizardStoredProgress,
  syncedVersion: number | null,
  lastFailure: WizardRefusal | null,
): WizardFacts {
  const connected = Boolean(status?.connected);
  const keysStored = (status?.keys ?? 0) > 0;
  const broker = progress.broker ?? null;
  const ipNeeded = broker === null || brokerNeedsIpRegistration(broker);
  return {
    brokerChosen: broker !== null || keysStored || connected,
    ipConfirmed: progress.ipConfirmedAt !== null || connected || !ipNeeded,
    keysStored,
    storageChosen: syncedVersion !== null ? "sync" : progress.storageChosen,
    connected,
    lastFailure,
  };
}
