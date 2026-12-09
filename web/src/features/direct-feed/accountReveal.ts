import { create } from "zustand";
import { ENGINE_KEY_ID } from "../../vault/protocol";

export const ACCOUNT_REVEAL_KEY = "tikk.accountReveal";

interface Reveal {
  readonly all: boolean;
  readonly except: readonly string[];
}

interface AccountRevealState extends Reveal {
  toggleRow(id: string): void;
  setAll(shown: boolean): void;
}

const HIDDEN: Reveal = { all: false, except: [] };

export function readReveal(): Reveal {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ACCOUNT_REVEAL_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return HIDDEN;
    const { all, except } = parsed as Partial<Record<keyof Reveal, unknown>>;
    const ids = Array.isArray(except) ? except.filter((id): id is string => typeof id === "string") : [];
    if (!ids.every((id) => ENGINE_KEY_ID.test(id))) return HIDDEN;
    return { all: all === true, except: ids };
  } catch {
    return HIDDEN;
  }
}

function writeReveal(next: Reveal): Reveal {
  try {
    if (!next.all && next.except.length === 0) localStorage.removeItem(ACCOUNT_REVEAL_KEY);
    else localStorage.setItem(ACCOUNT_REVEAL_KEY, JSON.stringify(next));
  } catch {
    return next;
  }
  return next;
}

export const isRevealed = (reveal: Reveal, id: string): boolean => reveal.all !== reveal.except.includes(id);

export const useAccountReveal = create<AccountRevealState>()((set) => ({
  ...readReveal(),
  toggleRow: (id) =>
    set((state) => writeReveal({ all: state.all, except: state.except.includes(id) ? state.except.filter((other) => other !== id) : [...state.except, id] })),
  setAll: (shown) => set(writeReveal({ all: shown, except: [] })),
}));
