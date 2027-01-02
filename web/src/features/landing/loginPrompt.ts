import { createContext, useContext } from "react";

export interface LoginPrompt {
  readonly openedBy: HTMLElement | null;
  toggle(trigger: HTMLElement, returnTo?: string): void;
}

const LoginPromptContext = createContext<LoginPrompt | null>(null);

export const LoginPromptProvider = LoginPromptContext.Provider;

export const useLoginPrompt = (): LoginPrompt | null => useContext(LoginPromptContext);
