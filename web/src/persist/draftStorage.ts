import { useAccountStore } from "../stores/account";

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): string[];
}

const ACCOUNT_PREFIX = "vv.account.";
const DRAFT_PREFIXES = ["vv.unsaved.", "vv.layout.draft.", "vv.drawing.completed."];

function accountScope(): string {
  const { screenAccount } = useAccountStore.getState();
  return screenAccount === null ? "" : `${ACCOUNT_PREFIX}${screenAccount}.`;
}

export const accountDrafts: DraftStorage = {
  getItem: (key) => localStorage.getItem(accountScope() + key),
  setItem: (key, value) => localStorage.setItem(accountScope() + key, value),
  removeItem: (key) => localStorage.removeItem(accountScope() + key),
  keys() {
    const scope = accountScope();
    const stored = Object.keys(localStorage);
    if (scope === "") return stored.filter((key) => !key.startsWith(ACCOUNT_PREFIX));
    return stored.filter((key) => key.startsWith(scope)).map((key) => key.slice(scope.length));
  },
};

function writeOrder(draft: string): number {
  try {
    const { updatedAt, order, revision, lastRevision } = JSON.parse(draft) as Record<string, unknown>;
    const written = updatedAt ?? order ?? revision ?? lastRevision;
    return typeof written === "number" ? written : 0;
  } catch {
    return 0;
  }
}

export function adoptUnownedDrafts(): void {
  const scope = accountScope();
  if (scope === "") return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!DRAFT_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      const unowned = localStorage.getItem(key);
      const owned = localStorage.getItem(scope + key);
      if (unowned !== null && (owned === null || writeOrder(unowned) > writeOrder(owned))) localStorage.setItem(scope + key, unowned);
      localStorage.removeItem(key);
    }
  } catch (e) {
    console.warn("계정 없이 남은 편집을 옮기지 못했습니다", e);
  }
}
