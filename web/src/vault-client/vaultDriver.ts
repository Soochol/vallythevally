import type { WizardFacts, WizardRefusal, WizardStoredProgress } from "../features/key-wizard/flow";
import type { VaultStatus } from "../vault/protocol";

export const PUBLIC_CONNECT_STAGES: readonly string[] = [
  "로그인 확인",
  "주문 서버 키 확인",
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
  return {
    ipConfirmed: progress.ipConfirmedAt !== null || connected,
    keysStored,
    storageChosen: syncedVersion !== null ? "sync" : progress.storageChosen,
    connected,
    lastFailure,
  };
}
