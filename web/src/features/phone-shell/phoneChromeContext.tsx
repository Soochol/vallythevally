import { createContext, type ReactNode, type RefObject, useContext } from "react";

export interface PhoneShellChromeValue {
  readonly menuOpen: boolean;
  readonly menuButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onOpenMenu: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenHome: () => void;
  readonly onOpenToday?: () => void;
}

const PhoneShellChromeContext = createContext<PhoneShellChromeValue | null>(null);

export function PhoneShellChromeProvider({
  value,
  children,
}: {
  readonly value: PhoneShellChromeValue;
  readonly children: ReactNode;
}) {
  return (
    <PhoneShellChromeContext.Provider value={value}>
      {children}
    </PhoneShellChromeContext.Provider>
  );
}

export function usePhoneShellChrome(): PhoneShellChromeValue | null {
  return useContext(PhoneShellChromeContext);
}
