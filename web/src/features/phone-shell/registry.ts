import { type ComponentType, lazy, type LazyExoticComponent, type RefObject } from "react";
import { isPhoneScreenName, type PhonePrimaryScreen, type PhoneScreenName } from "./routes";

export interface PhoneStockContext {
  readonly listSymbols?: readonly string[];
  readonly previewName?: string;
  readonly previewPrice?: number;
  readonly previewChangeRate?: number;
}

export interface PhoneScreenProps {
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly symbol: string;
  readonly section: string | null;
  readonly stockContext: PhoneStockContext | null;
  readonly menuOpen?: boolean;
  readonly menuButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly mode?: "page" | "chart";
  readonly forcePortrait?: boolean;
  readonly onSetForcePortrait?: (value: boolean) => void;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onSelectStockSymbol?: (symbol: string) => void;
  readonly onOpenChart: (symbol: string) => void;
  readonly onCloseChart: () => void;
  readonly onOpenScreen: (screen: PhonePrimaryScreen) => void;
  readonly onOpenFlow: (section?: string) => void;
  readonly onOpenMenu: () => void;
  readonly onSetSection: (section: string) => void;
  readonly onBack: () => void;
  readonly onOpenSearch: () => void;
}

export interface PhoneScreenModule {
  readonly default: ComponentType<PhoneScreenProps>;
}

export type PhoneScreenLoader = () => Promise<PhoneScreenModule>;

export interface PhoneScreenRegistry {
  has(name: PhoneScreenName): boolean;
  get(name: PhoneScreenName): LazyExoticComponent<ComponentType<PhoneScreenProps>> | null;
  names(): readonly PhoneScreenName[];
}

const SCREEN_GLOB_PATTERN = /(?:^|\/)phone-([a-z]+)\/screen\.tsx$/;

export function screenNameFromGlobPath(path: string): PhoneScreenName | null {
  const match = SCREEN_GLOB_PATTERN.exec(path);
  if (!match) return null;
  const candidate = match[1];
  return isPhoneScreenName(candidate) ? candidate : null;
}

export function createScreenRegistry(
  loaders: Readonly<Record<string, PhoneScreenLoader>>,
): PhoneScreenRegistry {
  const byName = new Map<PhoneScreenName, PhoneScreenLoader>();
  const cache = new Map<PhoneScreenName, LazyExoticComponent<ComponentType<PhoneScreenProps>>>();

  for (const [path, loader] of Object.entries(loaders)) {
    const name = screenNameFromGlobPath(path);
    if (name !== null) byName.set(name, loader);
  }

  return {
    has: (name) => byName.has(name),
    get: (name) => {
      const loader = byName.get(name);
      if (!loader) return null;
      const existing = cache.get(name);
      if (existing) return existing;
      const component = lazy(loader);
      cache.set(name, component);
      return component;
    },
    names: () => [...byName.keys()],
  };
}

const discoveredScreens = import.meta.glob<PhoneScreenModule>("../phone-*/screen.tsx");

export const phoneScreenRegistry: PhoneScreenRegistry = createScreenRegistry(discoveredScreens);
