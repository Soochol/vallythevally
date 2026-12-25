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

export function adoptUnownedDrafts(): void {
  const scope = accountScope();
  if (scope === "") return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!DRAFT_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(scope + key) === null) localStorage.setItem(scope + key, value);
      localStorage.removeItem(key);
    }
  } catch (e) {
    console.warn("계정 없이 남은 편집을 옮기지 못했습니다", e);
  }
}
