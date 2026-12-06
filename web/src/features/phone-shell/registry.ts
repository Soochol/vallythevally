import { type ComponentType, lazy, type LazyExoticComponent, type RefObject } from "react";
import type { PhoneShellTab } from "../../stores/selection";
import { isPhoneScreenName, type PhoneScreenName } from "./routes";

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
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onOpenTab: (tab: PhoneShellTab) => void;
  readonly onOpenFlow: (section?: string) => void;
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

export interface PhoneObserverModule {
  readonly startPhoneObserver?: () => () => void;
}

const discoveredScreens = import.meta.glob<PhoneScreenModule>("../phone-*/screen.tsx");
const discoveredObservers = import.meta.glob<PhoneObserverModule>("../phone-*/observer.ts", { eager: true });

export const phoneScreenRegistry: PhoneScreenRegistry = createScreenRegistry(discoveredScreens);

export function startDiscoveredObservers(): () => void {
  const cleanups: (() => void)[] = [];
  for (const mod of Object.values(discoveredObservers)) {
    if (typeof mod.startPhoneObserver === "function") {
      cleanups.push(mod.startPhoneObserver());
    }
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
