import { create } from "zustand";

const NOTE_KEY = "vv.accountSwitch";

export function noteAccountSwitch(): void {
  try {
    sessionStorage.setItem(NOTE_KEY, "1");
  } catch {}
}

function takeAccountSwitchNote(): boolean {
  try {
    const noted = sessionStorage.getItem(NOTE_KEY) !== null;
    sessionStorage.removeItem(NOTE_KEY);
    return noted;
  } catch {
    return false;
  }
}

interface AccountSwitchStore {
  noticed: boolean;
  dismiss(): void;
}

export const useAccountSwitchStore = create<AccountSwitchStore>()((set) => ({
  noticed: takeAccountSwitchNote(),
  dismiss: () => set({ noticed: false }),
}));
